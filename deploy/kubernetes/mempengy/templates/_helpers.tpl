{{/* The name every object of this release is built from. */}}
{{- define "mempengy.fullname" -}}
{{- default .Release.Name .Values.fullnameOverride | trunc 50 | trimSuffix "-" -}}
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
{{- if .Values.publicUrl -}}
{{- .Values.publicUrl -}}
{{- else if and .Values.ingress.enabled .Values.ingress.host -}}
{{- printf "%s://%s" (ternary "https" "http" (gt (len .Values.ingress.tls) 0)) .Values.ingress.host -}}
{{- end -}}
{{- end -}}

{{/* How a computer reaches the server: the service name, which works from another namespace too. */}}
{{- define "mempengy.hubUrl" -}}
{{- printf "http://%s-hub.%s.svc:%d" (include "mempengy.fullname" .) .Release.Namespace (int .Values.service.port) -}}
{{- end -}}

{{/* What a computer runs: the server's image, with whatever `computeImage` names in its place. */}}
{{- define "mempengy.computeImage" -}}
{{- printf "%s:%s" (.Values.computeImage.repository | default .Values.image.repository) (.Values.computeImage.tag | default .Values.image.tag | toString) -}}
{{- end -}}

{{- define "mempengy.computePullPolicy" -}}
{{- .Values.computeImage.pullPolicy | default .Values.image.pullPolicy -}}
{{- end -}}

{{/* "true" when the server starts computers as pods, so it needs the cluster API: from hub.compute.provisioner, or `rbac.provisioner` when the Hub config is your own (hub.rawConfig). */}}
{{- define "mempengy.startsPods" -}}
{{- if kindIs "bool" .Values.rbac.provisioner -}}
{{- if .Values.rbac.provisioner -}}true{{- end -}}
{{- else if eq (include "mempengy.provisioner" .) "kubernetes" -}}
true
{{- end -}}
{{- end -}}

{{- define "mempengy.provisioner" -}}
{{- $compute := .Values.hub.compute | default dict -}}
{{- default "none" $compute.provisioner -}}
{{- end -}}

{{/* Where started computers go: the namespace the admin named, else this release's. */}}
{{- define "mempengy.computeNamespace" -}}
{{- $compute := .Values.hub.compute | default dict -}}
{{- default .Release.Namespace $compute.namespace -}}
{{- end -}}

{{/* "true" when any configured authenticator uses the module. */}}
{{- define "mempengy.usesModule" -}}
{{- $module := .module -}}
{{- $found := false -}}
{{- range $id, $authenticator := (.root.Values.hub.authenticators | default dict) -}}
{{- if eq $authenticator.module $module -}}
{{- $found = true -}}
{{- end -}}
{{- end -}}
{{- if $found -}}true{{- end -}}
{{- end -}}

{{/* The Hub configuration file, built from `hub.*`. `hub.rawConfig` replaces it whole. */}}
{{- define "mempengy.hubConfig" -}}
{{- if .Values.hub.rawConfig -}}
{{- .Values.hub.rawConfig -}}
{{- else -}}
{{- $hub := .Values.hub -}}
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
{{- if not $compute.hubUrl -}}{{- $_ := set $compute "hubUrl" (include "mempengy.hubUrl" .) -}}{{- end -}}
{{- end -}}
{{- if and (eq (include "mempengy.provisioner" .) "kubernetes") (not $compute.namespace) -}}{{- $_ := set $compute "namespace" .Release.Namespace -}}{{- end -}}
{{- $_ := set $config "compute" $compute -}}
{{- end -}}
{{- toYaml $config -}}
{{- end -}}
{{- end -}}

{{/* Stops the install, with the reason, when the values contradict a rule the server enforces or the topology needs. */}}
{{- define "mempengy.validate" -}}
{{- if and .Values.agentInContainer.enabled (or (not .Values.networkPolicy.enabled) (ne (include "mempengy.provisioner" .) "kubernetes") (not .Values.database.secretName) .Values.joinedCompute.enabled) -}}
{{- fail "agentInContainer needs NetworkPolicy, the Kubernetes provisioner, a PostgreSQL secret and no joined computers." -}}
{{- end -}}
{{- $replicas := int .Values.replicas -}}
{{- $isHub := .Values.hub.enabled -}}
{{- $runsCommands := or (eq .Values.preset "solo") (eq .Values.preset "team") -}}
{{- $provisioner := include "mempengy.provisioner" . -}}
{{- if and $isHub (not .Values.hub.rawConfig) (not .Values.hub.authenticators) -}}
{{- fail "hub.enabled needs at least one authenticator in hub.authenticators (or hub.rawConfig). The examples folder of the chart shows each kind." -}}
{{- end -}}
{{- if and (not $isHub) (or .Values.hub.authenticators .Values.hub.compute .Values.hub.locations .Values.hub.git .Values.hub.storage .Values.hub.rawConfig) -}}
{{- fail "hub.authenticators, hub.compute, hub.locations, hub.git, hub.storage and hub.rawConfig only apply with hub.enabled: true." -}}
{{- end -}}
{{- if and $isHub $runsCommands (not .Values.acknowledgeSharedTrust) -}}
{{- fail "With a Hub and the solo or team preset, people's commands run inside the server's pod, where they can read its keys and other people's files. Set acknowledgeSharedTrust: true to accept that, or use preset: kubernetes." -}}
{{- end -}}
{{- if and $runsCommands (ne $provisioner "none") -}}
{{- fail "hub.compute.provisioner needs preset: kubernetes. The solo and team presets run commands in the server's own pod." -}}
{{- end -}}
{{- if and (ne $provisioner "none") (not $isHub) -}}
{{- fail "A provisioner needs hub.enabled: true, because computers are started for signed-in people." -}}
{{- end -}}
{{- if and (not (has $provisioner (list "none" "kubernetes"))) (not .Values.hub.rawConfig) -}}
{{- fail (printf "hub.compute.provisioner is %q. In a cluster use kubernetes (or none, with computers that join). The docker provisioner needs the Docker engine's socket." $provisioner) -}}
{{- end -}}
{{- if and .Values.joinedCompute.enabled $runsCommands -}}
{{- fail "joinedCompute needs preset: kubernetes. With solo or team the server runs commands itself." -}}
{{- end -}}
{{- if gt $replicas 1 -}}
{{- if $runsCommands -}}
{{- fail "The solo and team presets run commands in the server's pod and keep files on one volume: use replicas: 1, or preset: kubernetes for several servers." -}}
{{- end -}}
{{- if not .Values.database.secretName -}}
{{- fail "More than one replica needs a Postgres database: set database.secretName to a Secret that holds PENGY_DATABASE_URL." -}}
{{- end -}}
{{- if not .Values.persistence.enabled -}}
{{- fail "More than one replica needs the shared data volume (settings and secrets are files on it): persistence.enabled: true with accessMode ReadWriteMany." -}}
{{- end -}}
{{- if and (not .Values.persistence.existingClaim) (ne .Values.persistence.accessMode "ReadWriteMany") -}}
{{- fail "More than one replica needs persistence.accessMode ReadWriteMany, so every pod can write the data volume." -}}
{{- end -}}
{{- if include "mempengy.usesModule" (dict "root" . "module" "@mempengy/authenticator-saml") -}}
{{- fail "The SAML authenticator keeps its request and replay memory in one process. Run replicas: 1 with SAML, or sign in through OIDC when you need several replicas." -}}
{{- end -}}
{{- end -}}
{{- if and (include "mempengy.startsPods" .) (not .Values.rbac.create) (not .Values.serviceAccount.name) -}}
{{- fail "hub.compute.provisioner: kubernetes needs the right to create pods. Leave rbac.create: true, or grant it yourself to the service account named in serviceAccount.name." -}}
{{- end -}}
{{- if and (not .Values.secrets.create) (not .Values.secrets.existingSecret) -}}
{{- fail "Set secrets.existingSecret to the name of a Secret that holds the server's keys, or secrets.create: true for a trial." -}}
{{- end -}}
{{- end -}}
