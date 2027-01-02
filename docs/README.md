# Documentation

Start with [ARCHITECTURE.md](../ARCHITECTURE.md) for how the code is organised and where a change belongs. The files here go deeper on one area each.

## Running Mempengy (administrators)

| Document                                                       | Read it to                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [self-hosting.md](./self-hosting.md)                           | Run a single server with Docker Compose, set its variables, put it behind HTTPS, connect Desktop, serve managed models    |
| [helm-guide.md](./helm-guide.md)                               | Install on Kubernetes with Helm: a values file for every topology and every sign-in method, what the chart refuses        |
| [cognito-guide.md](./cognito-guide.md)                         | Sign in with Amazon Cognito: make the user pool and app client, then install                                              |
| [provisioning-guide.md](./provisioning-guide.md)               | Give each person a computer (process, Docker, Kubernetes), set limits and storage, understand what is scratch, git policy |
| [desktop-cloud-integration.md](./desktop-cloud-integration.md) | Connect Desktop to a cloud: pairing, sign-in, routing, scoping, BYOK                                                      |
| [hub-authentication.md](./hub-authentication.md)               | Configure sign-in (token, OIDC, OAuth2, SAML), groups, roles and identity attributes                                      |
| [hub-tenancy.md](./hub-tenancy.md)                             | See how one person's data is kept apart from another's, including Postgres row-level security                             |
| [database-migration-plan.md](./database-migration-plan.md)     | Point the server at Postgres, MySQL or S3 and know the operating limits                                                   |

## Changing the code (contributors and agents)

| Document                                                         | Read it to                                                                                                                                                                  |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [write-your-first-feature.md](./write-your-first-feature.md)     | Add a feature step by step                                                                                                                                                  |
| [stage-3-roles-and-topology.md](./stage-3-roles-and-topology.md) | Understand roles, the workspace executor, the channel, leases, shared state, the sandbox, git credentials, locations; has the status table of what is built and what is not |
| [hub-tenancy-features.md](./hub-tenancy-features.md)             | Make a feature work with several people on one server                                                                                                                       |
| [user-scopes.md](./user-scopes.md)                               | How per-user scopes and `AsyncLocalStorage` isolation work across core and features                                                                                         |
| [../packages/hub-sdk/README.md](../packages/hub-sdk/README.md)   | Write an authenticator, provisioner or model-authorizer module                                                                                                              |
| [../CONTRIBUTING.md](../CONTRIBUTING.md)                         | Set up, test, benchmark                                                                                                                                                     |

## Plans for work that is not finished

| Document                                                     | What is left                                                                                                                                                                        |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [stage-3-hub-plan.md](./stage-3-hub-plan.md)                 | The original Hub plan with a status table at the top, and the Kubernetes and LDAP design exercises. Open: separate loop role, `stage` delivery, per-group quotas, connector catalog |
| [spike-agent-in-container.md](./spike-agent-in-container.md) | Implemented on `dev`: one container per user with the agent loop inside, data and secrets in the control plane, `solo` and `team` removed                                        |
| [container-contract.md](./container-contract.md)             | What the control plane and a user's container agree on, for Phases 2 and 3 of that design                                                                                           |
| [control-plane-no-shared-pv-plan.md](./control-plane-no-shared-pv-plan.md) | Control-plane ephemeral storage, filesystem audit, and remaining verification |
| [cross-platform-plan.md](./cross-platform-plan.md)           | Windows and Linux desktop support                                                                                                                                                   |
| [computer-use-plan.md](./computer-use-plan.md)               | Computer use: phase 1 is built, later phases are planned                                                                                                                            |

Keep a plan only while it has open work. When the work is done, move what is true into the area's README, `ARCHITECTURE.md` or the provisioning guide, and delete the plan.
