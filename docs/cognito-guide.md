# Sign in with Amazon Cognito

This guide makes a Cognito user pool and app client, then points the Helm chart at it. The server signs people in with the bundled OpenID Connect authenticator (`@mempengy/authenticator-oidc`), and Cognito speaks standard OIDC: authorization code flow with PKCE, signed ID tokens, discovery document, refresh tokens. The finished values file is `deploy/kubernetes/mempengy/examples/auth-oidc-cognito.yaml`. Console menu names change from time to time; the AWS CLI commands in each step do the same thing and are the safer reference.

You need an AWS account, permission to manage Cognito, and the address the server will have (`https://pengy.example.com` below). **The address must be https.** Cognito accepts a plain `http://localhost` callback only for local tests.

## 1. Create the user pool

Console: **Amazon Cognito → User pools → Create user pool**.

1. **Application type**: Traditional web application. This makes an app client with a secret, which is what a server should use.
2. **Sign-in identifiers**: Email (add Username if you want one). People sign in with what you pick here.
3. **Required attributes**: `email`, plus `name` if you want it shown in the app.
4. **Return URL**: `https://pengy.example.com/auth/cognito/callback`. This is the callback the server uses (`/auth/<id>/callback`, and the id in the example file is `cognito`).
5. Create the pool, and note its **User pool ID** (like `eu-west-1_AbCdEfGhI`) and the **region** (`eu-west-1`).

CLI, if you prefer, with people added only by an administrator (drop `AllowAdminCreateUserOnly` to let anyone self-register):

```bash
aws cognito-idp create-user-pool --region eu-west-1 --pool-name mempengy \
  --username-attributes email --auto-verified-attributes email \
  --admin-create-user-config AllowAdminCreateUserOnly=true
```

## 2. Add a domain for the login page

Console: your pool → **Branding → Domain → Create** (older consoles: **App integration → Domain**). Pick a Cognito domain prefix such as `mempengy-acme`, or bring your own domain with a certificate. The login page is served from it.

```bash
aws cognito-idp create-user-pool-domain --region eu-west-1 --user-pool-id eu-west-1_AbCdEfGhI --domain mempengy-acme
```

## 3. Create the app client

Console: **Applications → App clients → Create app client** (older: **App integration → App clients**). Set:

| Setting                  | Value                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| App type                 | Confidential client (generate a client secret)                                                                      |
| App client name          | `mempengy`                                                                                                          |
| Authentication flows     | `ALLOW_REFRESH_TOKEN_AUTH` (and `ALLOW_USER_SRP_AUTH` or `ALLOW_USER_AUTH` if the console asks for one for sign-in) |
| Allowed callback URLs    | `https://pengy.example.com/auth/cognito/callback`                                                                   |
| Allowed sign-out URLs    | `https://pengy.example.com/`                                                                                        |
| Identity providers       | Cognito user pool (add Google, SAML, or others here if people should arrive through them)                           |
| OAuth grant types        | **Authorization code grant** only. Leave Implicit off.                                                              |
| OpenID Connect scopes    | `openid`, `email`, `profile`                                                                                        |
| Refresh token expiration | As long as you want a sign-in to last without asking again, such as 30 days                                         |
| ID token expiration      | The default (1 hour) is fine; the server refreshes it                                                               |

```bash
aws cognito-idp create-user-pool-client --region eu-west-1 --user-pool-id eu-west-1_AbCdEfGhI \
  --client-name mempengy --generate-secret \
  --explicit-auth-flows ALLOW_REFRESH_TOKEN_AUTH ALLOW_USER_SRP_AUTH \
  --allowed-o-auth-flows code --allowed-o-auth-flows-user-pool-client \
  --allowed-o-auth-scopes openid email profile \
  --callback-urls https://pengy.example.com/auth/cognito/callback \
  --logout-urls https://pengy.example.com/ \
  --supported-identity-providers COGNITO \
  --refresh-token-validity 30 --token-validity-units RefreshToken=days
```

The result holds the **Client ID**. Read the secret separately (the console shows it under the client's **Client secret**):

```bash
aws cognito-idp describe-user-pool-client --region eu-west-1 --user-pool-id eu-west-1_AbCdEfGhI \
  --client-id <client id> --query 'UserPoolClient.ClientSecret' --output text
```

## 4. Make an admin group and add people

Groups are how the server learns who is an administrator. Cognito sends a person's groups in the ID token as `cognito:groups`.

```bash
aws cognito-idp create-group --region eu-west-1 --user-pool-id eu-west-1_AbCdEfGhI --group-name pengy-admins
aws cognito-idp admin-create-user --region eu-west-1 --user-pool-id eu-west-1_AbCdEfGhI \
  --username you@example.com --user-attributes Name=email,Value=you@example.com Name=email_verified,Value=true
aws cognito-idp admin-add-user-to-group --region eu-west-1 --user-pool-id eu-west-1_AbCdEfGhI \
  --username you@example.com --group-name pengy-admins
```

In the console: **User management → Users → Create user**, and **User management → Groups → Create group**, then add the user to the group.

## 5. Install

Put the three values from the steps above into `auth-oidc-cognito.yaml`:

- `issuer`: `https://cognito-idp.<region>.amazonaws.com/<user pool id>`. This is **not** the login domain from step 2.
- `clientId`: from step 3.
- the host in `publicUrl` and `ingress.host`: the address you registered as the callback.

Make the Secret and install:

```bash
kubectl create namespace pengy
kubectl -n pengy create secret generic mempengy \
  --from-literal=PENGY_SECRET_KEY="$(openssl rand -hex 32)" \
  --from-literal=PENGY_SESSION_KEY="$(openssl rand -hex 32)" \
  --from-literal=COGNITO_CLIENT_SECRET='<the client secret from step 3>'
helm install pengy deploy/kubernetes/mempengy -n pengy -f deploy/kubernetes/mempengy/examples/auth-oidc-cognito.yaml
```

Open `https://pengy.example.com`, choose **Sign in with Cognito**, and sign in as the user from step 4. They land in the app as an administrator. To combine this with computers started per person, copy the `compute` block from `topology-hub-provisioned.yaml` into the same file.

## What to know

- **Issuer and discovery.** The server fetches `<issuer>/.well-known/openid-configuration` and refuses it if the `issuer` inside does not match exactly. A trailing slash, the wrong region, or the login domain in `issuer` all end in "Issuer mismatch" or "unavailable".
- **Who a person is.** Their id is `cognito:<sub>`, a stable identifier that never changes, even if they change their email. Nothing in the server relies on the email or the user name for identity.
- **`username` attribute.** `cognito:username` is always present. When the pool signs in by email, it is a generated id, which is a safe folder name. If you need the Linux `uid` and `gid` for home folders (see `storage-nfs-home.yaml`), add them as custom attributes in the pool (`custom:uid`, `custom:gid`), make them readable by the app client under **Attribute permissions**, and read them with `claim: 'custom:uid'`.
- **Sign-out.** Cognito's discovery document has no end-session address, so signing out of the app ends the app's session only. Cognito's own login cookie stays, so signing in again may not ask for a password until that cookie expires. People who share a computer should also visit your Cognito domain's `/logout` page (`https://<domain>/logout?client_id=<id>&logout_uri=https://pengy.example.com/`).
- **Groups change.** A change of group reaches the server the next time the session refreshes (`refreshAfterSeconds`, default 1 hour). Removing someone from Cognito stops the refresh at the next refresh.
- **Several servers.** OIDC works with `replicas` above 1 (unlike SAML); see `topology-hub-ha.yaml`.
- **Cognito's own limits.** Cognito's managed login page, MFA, password rules, self-registration and federation (Google, Apple, SAML, other OIDC) are all configured in the user pool. The server sees only the finished sign-in.
- **Not verified.** The values file is checked by `tests/helm-chart.test.ts` (it renders and the Hub config parses), and the field names follow Cognito's documentation. It has not been run against a real user pool.
