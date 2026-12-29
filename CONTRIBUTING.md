# Contributing to trainFinity

Thank you for your interest in trainFinity! This is an independently developed project focused on MARTA transit tracking, journey planning, historical analysis, and service reliability.

## Ways to Contribute

Contributions are welcome in several forms:

- Bug reports and reproducible test cases.
- Performance and accessibility improvements.
- Documentation corrections.
- Feature suggestions.
- Transit data accuracy improvements.
- Code contributions and regression tests.

## Reporting Bugs

When submitting an issue, please include, where applicable:

- A description of the problem.
- Steps to reproduce it.
- Expected and actual behavior.
- Device, operating system, and browser.
- Relevant screenshots or sanitized logs.

Please do not include API keys, credentials, personal location data, or other sensitive information.

## Submitting Code

1. Fork the repository.
2. Create a branch for your proposed changes.
3. Keep changes focused on a specific improvement.
4. Run relevant tests, lint checks, and production builds.
5. Submit a pull request describing your changes and validation results.

For substantial architectural changes, consider opening an issue before implementation.

## Development Principles

Contributions should prioritize:

- Accuracy over speculation.
- Performance and resource efficiency.
- Maintainable and reusable code.
- Accessibility and passenger usability.
- Clear separation between observed, inferred, scheduled, predicted, and confirmed transit data.
- Preservation of existing functionality and database compatibility.

New statistical or predictive features should include appropriate validation, limitations, and evidence requirements.

Avoid unnecessary dependencies, duplicated infrastructure, and unrelated changes.

## Testing

Run the relevant existing test suites before submitting changes. Where possible, include regression tests for corrected defects.

Clearly distinguish simulated test results from observations collected through live MARTA feeds.

### Current verification commands

```sh
npm run test:history
npm run test:alerts
npm run test:bus
npm run test:journeys
npm run test:return
npm run test:regression
npm run test:mobile
npm run test:location
npm run test:simulation
npm run test:intelligence
npm run lint
npm run build
npm run mobile:build
npm run bench
```

Some suites overlap; do not sum their totals as unique tests. `build` includes TypeScript checks for the app and server. The mobile command builds assets, not an APK/device test. Browser replay, retained-database profiling prerequisites and optional `npm run test:intelligence:browser` are documented in [PHASE_9_3_2.md](PHASE_9_3_2.md#validation-reproducibility-and-readiness). Keep retained-data tests read-only or on an isolated backup; ordinary regression/benchmark fixtures must not mutate a live history database.

## Project Scope

trainFinity currently focuses on the MARTA transit network in metropolitan Atlanta. Contributions should generally align with this scope.

## Maintainer Availability

trainFinity is independently maintained. Issues and pull requests will be reviewed as time permits.

Submitting a contribution does not guarantee acceptance or a response within a particular timeframe. The maintainer reserves the right to decline changes that do not align with the project's direction.

Thank you for helping improve trainFinity.
