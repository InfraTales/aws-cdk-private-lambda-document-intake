// Compare esbuild input metadata to the actual synthesized application Lambda assets.
// Run after npm run synth. No AWS calls; this deliberately excludes CDK-generated
// custom-resource providers, managed Lambda runtimes/layers and the build toolchain.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, version as esbuildVersion } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'cdk.out');
const template = JSON.parse(readFileSync(join(out, 'DocumentIntake.template.json'), 'utf8'));
const watched = ['cross-spawn', 'js-yaml', 'aws-cdk-lib', '@aws-cdk/cloud-assembly-schema', 'minimatch', 'semver'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const entries = { Authorizer: 'authorizer', Api: 'api', Processor: 'processor' };
let failed = false;
console.log(JSON.stringify({ esbuildVersion, node: process.version, scope: 'three synthesized application assets, not deployed units' }));
for (const [construct, entry] of Object.entries(entries)) {
  const matches = Object.values(template.Resources).filter(resource =>
    resource.Type === 'AWS::Lambda::Function' &&
    resource.Metadata?.['aws:cdk:path'] === `DocumentIntake/${construct}/Resource`);
  if (matches.length !== 1) throw new Error(`Missing or ambiguous ${construct} synthesized resource`);
  const resource = matches[0];
  const assetPath = join(out, resource.Metadata['aws:asset:path']);
  const assetFiles = readdirSync(assetPath).sort();
  if (assetFiles.join(',') !== 'index.js') throw new Error(`Unexpected files in ${construct} asset; review package reachability`);
  const actualSha = digest(readFileSync(join(assetPath, 'index.js')));
  // Same flags as NodejsFunction in lib/document-intake-stack.ts; require
  // byte identity with that actual asset, rather than inferring from npm omit=dev.
  const result = await build({
    absWorkingDir: root,
    entryPoints: [`lambda/${entry}.ts`],
    bundle: true, minify: true, platform: 'node', target: 'node24',
    outfile: 'index.js', metafile: true, write: false,
  });
  const output = result.outputFiles.find(file => file.path.endsWith('index.js'));
  if (!output) throw new Error(`No esbuild output for ${entry}`);
  const rebuiltSha = digest(output.contents);
  const emittedInputs = Object.values(result.metafile.outputs)
    .flatMap(item => Object.entries(item.inputs))
    .filter(([, value]) => value.bytesInOutput > 0);
  const inputsFor = pkg => emittedInputs.filter(([input]) =>
    input.replaceAll('\\', '/').includes(`node_modules/${pkg}/`));
  const found = Object.fromEntries(watched.map(pkg => [pkg, inputsFor(pkg).map(([input]) => input)]));
  const nonBuiltinExternalImports = [...new Set(Object.values(result.metafile.outputs)
    .flatMap(item => item.imports).filter(item => item.external && !isBuiltin(item.path)).map(item => item.path))];
  const byteMatch = actualSha === rebuiltSha;
  console.log(JSON.stringify({ entry, asset: resource.Metadata['aws:asset:path'], actualSha, rebuiltSha,
    byteMatch, emittedInputCount: emittedInputs.length, found, nonBuiltinExternalImports }));
  if (!byteMatch || Object.values(found).some(inputs => inputs.length) || nonBuiltinExternalImports.length) failed = true;
}
if (failed) {
  console.error('Bundle reachability evidence changed; HOLD for investigation.');
  process.exitCode = 1;
}
