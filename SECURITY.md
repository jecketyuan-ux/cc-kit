# Security

cc-kit installs skills that other people wrote, and a skill can run commands on your computer. A flaw in cc-kit can therefore matter even though it only works with local files.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private form instead: [Report a vulnerability](https://github.com/jecketyuan-ux/cc-kit/security/advisories/new). Include the version (`cc-kit --version`), your operating system, and the smallest skill or command that shows the problem.

Only the latest published version gets fixes.

## What counts

These are vulnerabilities in cc-kit:

- The review before an install leaves out something that the skill runs or allows: a hook, a command in the text, an entry in `allowed-tools`, a script, a program.
- Text from a skill, a repository, or a git server changes or hides other parts of the output.
- An install writes outside the skills directory, follows a link out of the skill, or runs something from the skill.
- A password or token from a URL shows up in the output or in an installed file.
- An install, also one that is interrupted, loses a skill or damages the repository it is started in.

These are not:

- A skill that does harm, when the review showed what it runs. cc-kit lists; it does not judge, and it does not detect malicious skills. Read the review, and install only from sources you trust.
- What a script does once it runs. The review names scripts but does not analyze them.
- Anything in skills that were not installed with cc-kit. `doctor` checks the format of files, not their safety.
