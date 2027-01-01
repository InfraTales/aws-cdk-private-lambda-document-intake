# Dependency security evidence and release gate

Checked in a temporary clone of the draft branch on 2027-01-01 with Node.js 24.24.0, npm 11.21.3 and the repository's lockfile. No AWS resources or credentials were used. Re-run on the final revision; the advisory database and package versions change.

## Baseline and targeted remediation

The earlier PR CI installation reported 23 findings (21 moderate, one high, one critical). A fresh local `npm audit --json` and `npm audit --omit=dev --json` reproduced those counts. The high and critical findings were transitive development-tool dependencies, not direct application imports:

| Package | Old → updated version | Why present | Advisory |
|---|---|---|---|
| cross-spawn | 7.0.6 → 7.1.2 | dev-only via execa and foreground-child (Jest/glob tooling) | [Windows command injection](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), [Windows argument injection](https://github.com/advisories/GHSA-m6qr-m48x-3xhh), [Windows command injection](https://github.com/advisories/GHSA-w3gc-668g-rf8f) |
| js-yaml | 3.15.2 → 3.15.3 | dev-only via @istanbuljs/load-nyc-config (coverage tooling) | [Uncontrolled resource consumption](https://github.com/advisories/GHSA-2xrw-5p2q-h55j) |

`npm update cross-spawn js-yaml --package-lock-only --ignore-scripts --no-audit --no-fund` changed exactly these two lockfile package entries (version, registry URL, integrity). No forced major update, package.json change, or broad upgrade was done. Both selected versions fit the existing parent ranges. Reinstalled from the modified lockfile and independently re-ran audit:

| Scope | Before | After |
|---|---|---|
| Full installed dependency graph | 21 moderate, 1 high, 1 critical (23) | 21 moderate, 0 high, 0 critical (21) |
| Non-dev dependency graph | 4 moderate | 4 moderate |

Remaining moderate findings include development Jest/glob tooling and the non-dev CDK dependency chain (`aws-cdk-lib`, `@aws-cdk/cloud-assembly-schema`, `minimatch`, `semver`), including [minimatch amplification](https://github.com/advisories/GHSA-g3hv-75wg-m249), [minimatch escaping](https://github.com/advisories/GHSA-c859-jr93-m5j4), and [semver range parsing](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). The remaining packages are not declared as resolved merely because the high threshold passes.

## Application Lambda bundle reachability

CDK synthesis creates distinct application assets for Authorizer, Api and Processor. The new script rebuilds each entry using the same esbuild flags as NodejsFunction, requires the rebuilt JavaScript's SHA-256 to exactly match the corresponding resource's actual synthesized `index.js` (not merely a similarly named local file), and inspects the emitted-input metadata and external imports. It fails on a byte mismatch, watched-package code inclusion, or non-Node-built-in external import; an output mismatch means evidence is inconclusive, requiring review. This is an explicit scoped check for the relevant advisory packages, not an arbitrary runtime vulnerability proof.

Local observations using the patched lockfile, esbuild 0.28.2:

| Asset | SHA-256 | Emitted inputs | Relevant watched package code |
|---|---|---:|---|
| Authorizer | `45ebb2726879612d6f68040dd3160551c9ebfe64f492f1164695133d608811df` | 519 | None |
| Api | `3b1281e666e63ca661e4e700dfb4337fbe445ccf455567dccff6f6cfb7e85ddb` | 586 | None |
| Processor | `a6637e32927152c9d4e2bd73ce524e44fe0b21f5d7e89f87faa0801a1daab741` | 583 | None |

The three byte matches were exact. The analysis found no emitted source from cross-spawn, js-yaml, CDK library/schema, minimatch or semver. All emitted external imports were Node built-ins. Thus the reviewed affected packages were not found in the **synthesized application Lambda JavaScript assets**. The two high/critical issues were relevant to development/CI tooling and have now been patched; residual moderate packages still affect build/test/synth tooling and warrant examination. This does not mean that live deployed artifacts are identical or that the stack has no exploitable vulnerabilities.

CDK-generated providers are outside the three-application-asset comparison. The synthesized default-security-group custom resource has its own two JavaScript files (uses Node built-ins and a runtime SDK EC2 client; no installed npm application tree packaged there), and the S3 notification provider is inline Python using the managed SDK. Their provenance, runtime SDK dependencies, AWS-managed runtime updates, potential dynamic module loading and any future layers require separate release review; no broad statement about the deployed stack follows from this check.

## Reproduce and enforce

```bash
npm ci
npm audit --audit-level=high
npm audit --omit=dev --audit-level=high
npm run check
node scripts/audit-bundles.mjs
```

CI now gates high and critical findings in both full/non-dev graphs and the scoped synthesized-asset comparison. Lower-severity findings still appear in audit output. A release owner/security reviewer must review all remaining findings and any changes in build-time exposure, fix them with separately tested compatible updates or explicitly accept a time-bounded exception with owner, rationale and review date. Do not treat threshold success, absent emitted inputs or local synthesis as proof of patching the AWS-managed runtime or a guarantee of deployment safety. The [release gate](release-gate.md) remains HOLD.
