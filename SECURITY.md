# Security policy

ClinNote is a client-side clinical language readability and medication-safety workbench. It is designed to run locally in the browser without sending note text to a network service.

## Supported versions

| Version | Supported |
| --- | --- |
| Latest `main` | yes |

## Reporting a vulnerability

Report suspected security vulnerabilities privately through GitHub's security advisory form:

https://github.com/draarivpatel-ui/clinnote/security/advisories/new

Do not open a public issue for a security problem. Never include real patient data. Use synthetic text only, redact all identifiers, and include the affected component, browser or Node.js version, steps to reproduce, and the commit tested.

We aim to acknowledge reports within 3 business days, complete an initial triage within 14 days, and release a fix or mitigation within 90 days when a report is confirmed. Please keep the report private while coordinated disclosure is underway.

## Scope

In scope are unexpected network transmission of note text, unsafe DOM injection, local data exposure, medication-text parser confusion with a security impact, and repository or workflow misconfiguration. Clinical accuracy limitations are safety-critical defects but should still use synthetic examples and the private advisory form when they could affect users.
