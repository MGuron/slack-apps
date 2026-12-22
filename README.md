# Terrorbytes 4561 Slack Apps

This NX & NPM Workspaces repo houses all of the custom Slack apps used in the Terrorbytes Slack workspace.

## Apps

### [PO-Notifications](packages/po-notifications/README.md)
* Sends a message with a summary of all unordered, unnaproved, and uninventoried items from the PO sheet

### [PO-Multi Import](packages/po-multi-import/README.md)
* Allows for adding multiple items to the PO sheet. Call it in slack with `/po-multi-import`

### [PO-CSV Import](packages/po-csv-import/README.md)
* Import CSVs from FRCBom, matches SKUs to shopify links, adds items to the PO sheet


## Running Commands

to run tests on all projects:
```sh
nx run-many -- -t test
```

Similarly, to deploy all:
```sh
nx run-many -- -t deploy
```
## NX Monorepo

[Learn more about this workspace setup and its capabilities](https://nx.dev/docs/technologies/typescript/introduction?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects) or run `npx nx graph` to visually explore what was created. Now, let's get you up to speed!

If you haven't connected to Nx Cloud yet, [complete your setup here](https://cloud.nx.app/get-started). Get faster builds with remote caching, distributed task execution, and self-healing CI. [See how your workspace can benefit](#nx-cloud).

## Generate a library

```sh
npx nx g @nx/js:lib packages/pkg1 --publishable --importPath=@my-org/pkg1
```

## Run tasks

To build the library use:

```sh
npx nx run pkg1:build
```

To run any task with Nx use:

```sh
npx nx run <project-name>:<target>
```

These targets are either [inferred automatically](https://nx.dev/docs/concepts/inferred-tasks?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects) or defined in the `project.json` or `package.json` files.

[More about running tasks in the docs &raquo;](https://nx.dev/docs/features/run-tasks?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)

## Affected Projects

Find projects affected by changes in the current branch.

```bash
# Affected since base branch (auto-detected)
nx show projects --affected

# Affected with explicit base
nx show projects --affected --base=main
nx show projects --affected --base=origin/main

# Affected between two commits
nx show projects --affected --base=abc123 --head=def456

# Affected apps only
nx show projects --affected --type app

# Affected excluding e2e projects
nx show projects --affected --exclude="*-e2e"

# Affected by uncommitted changes
nx show projects --affected --uncommitted

# Affected by untracked files
nx show projects --affected --untracked
```
## Versioning and releasing

To version and release the library use

```
npx nx release
```

Pass `--dry-run` to see what would happen without actually releasing the library.

[Learn more about Nx release &raquo;](https://nx.dev/docs/features/manage-releases?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)

## Keep TypeScript project references up to date

Nx automatically updates TypeScript [project references](https://www.typescriptlang.org/docs/handbook/project-references.html) in `tsconfig.json` files to ensure they remain accurate based on your project dependencies (`import` or `require` statements). This sync is automatically done when running tasks such as `build` or `typecheck`, which require updated references to function correctly.

To manually trigger the process to sync the project graph dependencies information to the TypeScript project references, run the following command:

```sh
npx nx sync
```

You can enforce that the TypeScript project references are always in the correct state when running in CI by adding a step to your CI job configuration that runs the following command:

```sh
npx nx sync:check
```

## Feature Roadmap
* Create an app to produce quick order CSVs for digikey, mouser, WCP, Andymark, etc
* Run the summary on a daily/weekly basis, send personalized notifs to certain categories of approvers?
* Make a sheets plugin to make a custom Amazon link with all ASINs and quantities of approved but un-purchased items
* Make a good amazon link cleaner
* Convert the current PO addition workflow to only use the multi-upload
* Create PO training
* Migrate to Terrorbytes org
* Move more code to the shared-cloudflare-config and other libraries

Longer term