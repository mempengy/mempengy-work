{{/* The name every object of this release is built from. */}}
{{- define "mempengy.fullname" -}}
{{- default .Release.Name .Values.resourceNamePrefix | trunc 50 | trimSuffix "-" -}}
{{- end -}}

{{- define "mempengy.labels" -}}
app.kubernetes.io/name: mempengy
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{- end -}}

{{/* What a Service and a PodDisruptionBudget pick the server's pods by. */}}
{{- define "mempengy.hubSelector" -}}
app.kubernetes.io/name: mempengy
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: hub
{{- end -}}

{{/* The label that marks a computer, whoever starts it: the server's provisioner sets the same one on the pods it makes. */}}
{{- define "mempengy.computerSelector" -}}
app.kubernetes.io/name: mempengy-compute
{{- end -}}

{{/* The pod `helm test` runs, which the network policy lets reach the server. */}}
{{- define "mempengy.testSelector" -}}
app.kubernetes.io/name: mempengy
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: test
{{- end -}}

{{- define "mempengy.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "mempengy.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{/* The Secret that holds the server's keys. */}}
{{- define "mempengy.secretName" -}}
{{- if .Values.secrets.create -}}
{{- include "mempengy.fullname" . -}}
{{- else -}}
{{- .Values.secrets.existingSecret -}}
{{- end -}}
{{- end -}}

{{/* The address people sign in at: set by hand, else the ingress host. */}}
{{- define "mempengy.publicUrl" -}}
{{- if .Values.hub.publicUrl -}}
{{- .Values.hub.publicUrl -}}
{{- else if and .Values.ingress.enabled .Values.ingress.host -}}
{{- printf "%s://%s" (ternary "https" "http" (gt (len .Values.ingress.tls) 0)) .Values.ingress.host -}}
{{- end -}}
{{- end -}}

{{/* How a computer reaches the server: the service name, which works from another namespace too. */}}
{{- define "mempengy.hubUrl" -}}
{{- printf "http://%s-hub.%s.svc:%d" (include "mempengy.fullname" .) .Release.Namespace (int .Values.service.port) -}}
{{- end -}}

{{/* What a provisioned workspace runs. */}}
{{- define "mempengy.computeImage" -}}
{{- printf "%s:%s" .Values.workspace.image.repository (.Values.workspace.image.tag | toString) -}}
{{- end -}}

{{- define "mempengy.computePullPolicy" -}}
{{- .Values.workspace.image.pullPolicy -}}
{{- end -}}

{{/* "true" when the server starts computers as pods, so it needs the cluster API: from hub.config.compute.provisioner, or `rbac.provisioner` when the Hub config is your own (hub.config.rawConfig). */}}
{{- define "mempengy.startsPods" -}}
{{- if kindIs "bool" .Values.rbac.provisioner -}}
{{- if .Values.rbac.provisioner -}}true{{- end -}}
{{- else if eq (include "mempengy.provisioner" .) "kubernetes" -}}
true
{{- end -}}
{{- end -}}

{{- define "mempengy.provisioner" -}}
{{- $compute := .Values.hub.config.compute | default dict -}}
{{- default "none" $compute.provisioner -}}
{{- end -}}

{{/* Where started computers go: the namespace the admin named, else this release's. */}}
{{- define "mempengy.computeNamespace" -}}
{{- $compute := .Values.hub.config.compute | default dict -}}
{{- default .Release.Namespace $compute.namespace -}}
{{- end -}}

{{/* "true" when any configured authenticator uses the module. */}}
{{- define "mempengy.usesModule" -}}
{{- $module := .module -}}
{{- $found := false -}}
{{- range $id, $authenticator := (.root.Values.hub.config.authenticators | default dict) -}}
{{- if eq $authenticator.module $module -}}
{{- $found = true -}}
{{- end -}}
{{- end -}}
{{- if $found -}}true{{- end -}}
{{- end -}}

{{/* The Hub configuration file, built from `hub.*`. `hub.rawConfig` replaces it whole. */}}
{{- define "mempengy.hubConfig" -}}
{{- if .Values.hub.config.rawConfig -}}
{{- .Values.hub.config.rawConfig -}}
{{- else -}}
{{- $hub := .Values.hub.config -}}
{{- $config := dict "version" 1 -}}
{{- $publicUrl := include "mempengy.publicUrl" . -}}
{{- if $publicUrl -}}{{- $_ := set $config "publicUrl" $publicUrl -}}{{- end -}}
{{- if $hub.modulesDir -}}{{- $_ := set $config "modulesDir" $hub.modulesDir -}}{{- end -}}
{{- if $hub.modules -}}{{- $_ := set $config "modules" $hub.modules -}}{{- end -}}
{{- $_ := set $config "authenticators" $hub.authenticators -}}
{{- if $hub.roles -}}{{- $_ := set $config "roles" $hub.roles -}}{{- end -}}
{{- if $hub.storage -}}{{- $_ := set $config "storage" $hub.storage -}}{{- end -}}
{{- if $hub.git -}}{{- $_ := set $config "git" $hub.git -}}{{- end -}}
{{- if $hub.locations -}}{{- $_ := set $config "locations" $hub.locations -}}{{- end -}}
{{- $compute := deepCopy ($hub.compute | default dict) -}}
{{- if $compute -}}
{{- if ne (include "mempengy.provisioner" .) "none" -}}
{{- if not $compute.image -}}{{- $_ := set $compute "image" (include "mempengy.computeImage" .) -}}{{- end -}}
{{- if and (eq (include "mempengy.provisioner" .) "kubernetes") (not $compute.imagePullPolicy) -}}{{- $_ := set $compute "imagePullPolicy" (include "mempengy.computePullPolicy" .) -}}{{- end -}}
{{- if and .Values.workspace.image.pullSecrets (not $compute.imagePullSecrets) -}}{{- $_ := set $compute "imagePullSecrets" .Values.workspace.image.pullSecrets -}}{{- end -}}
{{- if not $compute.hubUrl -}}{{- $_ := set $compute "hubUrl" (include "mempengy.hubUrl" .) -}}{{- end -}}
{{- end -}}
{{- if and (eq (include "mempengy.provisioner" .) "kubernetes") (not $compute.namespace) -}}{{- $_ := set $compute "namespace" .Release.Namespace -}}{{- end -}}
{{- $_ := set $config "compute" $compute -}}
{{- end -}}
{{- toYaml $config -}}
{{- end -}}
{{- end -}}

{{- define "mempengy.hasModels" -}}
{{- if or .Values.models.rawConfig .Values.models.config.providers .Values.models.config.modelAuthorizers -}}true{{- end -}}
{{- end -}}

{{- define "mempengy.modelConfig" -}}
{{- if .Values.models.rawConfig -}}
{{- .Values.models.rawConfig -}}
{{- else -}}
{{- $config := deepCopy .Values.models.config -}}
{{- if not $config.modulesDir -}}{{- $_ := unset $config "modulesDir" -}}{{- end -}}
{{- if not $config.modules -}}{{- $_ := unset $config "modules" -}}{{- end -}}
{{- toYaml $config -}}
{{- end -}}
{{- end -}}

{{/* Stops the install, with the reason, when the values contradict a rule the server enforces or the topology needs. */}}
{{- define "mempengy.validate" -}}
{{- if and .Values.models.rawConfig (or .Values.models.config.providers .Values.models.config.modelAuthorizers .Values.models.config.modulesDir .Values.models.config.modules (ne (int .Values.models.config.version) 1) (ne (int .Values.models.config.maxCacheTtlSeconds) 300)) -}}
{{- fail "models.rawConfig cannot be combined with structured model settings." -}}
{{- end -}}
{{- if and .Values.hub.config.rawConfig (or .Values.hub.config.authenticators (omit .Values.hub.config.compute "podNamePrefix") (ne .Values.hub.config.compute.podNamePrefix "workspace-") .Values.hub.config.modulesDir .Values.hub.config.modules .Values.hub.config.roles .Values.hub.config.storage .Values.hub.config.git .Values.hub.config.locations) -}}
{{- fail "hub.config.rawConfig cannot be combined with structured Hub settings." -}}
{{- end -}}
{{- if and .Values.workspace.image.pullSecrets .Values.hub.config.compute.imagePullSecrets -}}
{{- fail "Set workspace.image.pullSecrets or hub.config.compute.imagePullSecrets, not both." -}}
{{- end -}}
{{- if and .Values.proxy.enabled (or (not .Values.networkPolicy.enabled) (ne (include "mempengy.provisioner" .) "kubernetes") (not .Values.database.secretName)) -}}
{{- fail "proxy.enabled needs NetworkPolicy, the Kubernetes provisioner, and a PostgreSQL secret." -}}
{{- end -}}
{{- $replicas := int .Values.hub.replicaCount -}}
{{- $isHub := .Values.hub.config.enabled -}}
{{- $provisioner := include "mempengy.provisioner" . -}}
{{- if and $isHub (not .Values.hub.config.rawConfig) (not .Values.hub.config.authenticators) -}}
{{- fail "hub.config.enabled needs at least one authenticator in hub.config.authenticators (or hub.config.rawConfig). The examples folder of the chart shows each kind." -}}
{{- end -}}
{{- if and (not $isHub) (or .Values.hub.config.authenticators (omit .Values.hub.config.compute "podNamePrefix") .Values.hub.config.locations .Values.hub.config.git .Values.hub.config.storage .Values.hub.config.rawConfig) -}}
{{- fail "hub.config authenticator, compute, location, git and storage settings only apply with hub.config.enabled: true." -}}
{{- end -}}
{{- if and (ne $provisioner "none") (not $isHub) -}}
{{- fail "A provisioner needs hub.config.enabled: true, because agent pods are started for signed-in people." -}}
{{- end -}}
{{- if and (not (has $provisioner (list "none" "kubernetes"))) (not .Values.hub.config.rawConfig) -}}
{{- fail (printf "hub.config.compute.provisioner is %q. In a cluster use kubernetes. The docker provisioner needs the Docker engine's socket." $provisioner) -}}
{{- end -}}
{{- if gt $replicas 1 -}}
{{- if not .Values.database.secretName -}}
{{- fail "More than one replica needs a Postgres database: set database.secretName to a Secret that holds PENGY_DATABASE_URL." -}}
{{- end -}}
{{- if and .Values.persistence.enabled (not .Values.persistence.existingClaim) (ne .Values.persistence.accessMode "ReadWriteMany") -}}
{{- fail "More than one replica needs a ReadWriteMany data volume, or an existing claim with shared access." -}}
{{- end -}}
{{- if include "mempengy.usesModule" (dict "root" . "module" "@mempengy/authenticator-saml") -}}
{{- fail "The SAML authenticator keeps its request and replay memory in one process. Run hub.replicaCount: 1 with SAML, or sign in through OIDC when you need several replicas." -}}
{{- end -}}
{{- end -}}
{{- if and (include "mempengy.startsPods" .) (not .Values.rbac.create) (not .Values.serviceAccount.name) -}}
{{- fail "hub.config.compute.provisioner: kubernetes needs the right to create pods. Leave rbac.create: true, or grant it yourself to the service account named in serviceAccount.name." -}}
{{- end -}}
{{- if and (not .Values.secrets.create) (not .Values.secrets.existingSecret) -}}
{{- fail "Set secrets.existingSecret to the name of a Secret that holds the server's keys, or secrets.create: true for a trial." -}}
{{- end -}}
{{- end -}}
