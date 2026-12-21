# Security policy

## Reporting a problem

If you find a security problem in Config Truth, please report it privately. Please do not describe it in a public
issue.

Use GitHub's private vulnerability reporting: go to the
[Security tab of the repository](https://github.com/Shaugato/config-truth/security) and choose
**Report a vulnerability**. Please include what you found, how to reproduce it, and what an attacker could do with it.
Leave out any real data from your Jira site.

If that button is not there, [open an issue](https://github.com/Shaugato/config-truth/issues) titled "Security
contact request", with no details of the problem, and I will reply with a private way to send them.

I will acknowledge your report, keep you updated while I look into it, and credit you in the fix if you would like.

## Scope

The app runs on Atlassian's Forge platform and reads Jira configuration. Things I especially want to hear about:

- any way for someone who is not a Jira admin to call the app or read its stored snapshot
- any way for the app to write to Jira, or to send data outside Atlassian
- any way for an imported automation export to run code or change what the app stores beyond its own references

Problems in Forge, Jira or Atlassian's platform itself should go to Atlassian's own security reporting.

## Supported versions

Only the latest version on the `main` branch, and the version installed from the install link in the
[README](README.md#install), are supported.
