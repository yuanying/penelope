# penelope
#
# The one entry point for both languages: the Sentinel is Go, everything else
# is TypeScript (ADR-0001). CI calls these targets and nothing else, so there is
# nothing that can be run in CI but not on a laptop.
#
# `make test` passes with nothing but the Go and Node toolchains and is the loop
# to stay in while developing. Tests that need more than that (a cluster, root,
# an outside service) go behind a target or a build tag of their own, so that
# `make test` never picks them up.
#
# golangci-lint, govulncheck and kustomize are declared in go.mod's tool
# directive and run through `go tool`, so every checkout runs the same version
# and nothing is installed globally.

SHELL := /usr/bin/env bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help

GO ?= go
NPM ?= npm

# The version written into the binaries and the images. The release workflow
# passes the tag.
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS ?= -s -w -X main.version=$(VERSION)

# The Go packages with tests behind the netns build tag, and how to get root.
NETNS_PKGS ?= ./internal/origdst ./internal/proxy
SUDO ?= sudo

##@ General

.PHONY: help
help: ## Show this help.
	@awk 'BEGIN {FS = ":.*##"} \
		/^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5) } \
		/^[a-zA-Z0-9_-]+:.*?##/ { printf "  \033[36m%-22s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

# The npm workspaces are installed from the lock whenever it or a package.json
# is newer than the last install, so the TypeScript targets work on a fresh
# checkout without a separate step. npm writes node_modules/.package-lock.json
# on every install.
node_modules/.package-lock.json: package.json package-lock.json $(wildcard packages/*/package.json)
	$(NPM) ci

##@ Build

.PHONY: build
build: build-go build-ts ## Build everything.

.PHONY: build-go
build-go: ## Build the Sentinel into bin/.
	CGO_ENABLED=0 $(GO) build -trimpath -ldflags "$(LDFLAGS)" -o bin/sentinel ./cmd/sentinel

.PHONY: build-ts
build-ts: node_modules/.package-lock.json ## Compile every npm workspace into its dist/.
	$(NPM) run build

IMAGES ?= sentinel backend receivers sandbox house

.PHONY: image-targets
image-targets: ## Print the image targets as a JSON array for GitHub Actions. Needs jq.
	@jq -cn --args '$$ARGS.positional' $(IMAGES)

.PHONY: images
images: ## Build every release image as penelope-<target>:$(VERSION) and probe the sandbox cutout as UID 1000.
	for target in $(IMAGES); do \
		docker build --target "$$target" --build-arg VERSION="$(VERSION)" \
			--tag "penelope-$$target:$(VERSION)" . ; \
		if [ "$$target" = sandbox ]; then \
			docker run --rm --user 1000 --entrypoint /opt/penelope/drawer-venv/bin/python \
				"penelope-$$target:$(VERSION)" -IB /opt/penelope/drawer/cutout.py \
				/opt/penelope/models/isnet-anime.onnx probe; \
		fi; \
	done

.PHONY: sandbox-base-inputs
sandbox-base-inputs: ## Print the base input fingerprint. Set BASE_CONTEXT to write a new build directory.
	@node .github/scripts/sandbox-base.mjs "$${BASE_CONTEXT:-}"

.PHONY: check-sandbox-base
check-sandbox-base: ## Build the sandbox base locally and load its cutout model as UID 1000.
	@dir=$$(mktemp -d); trap 'rm -rf "$$dir"' EXIT; \
		node .github/scripts/sandbox-base.mjs "$$dir/context"; \
		image="penelope-sandbox-base:$(VERSION)"; \
		docker buildx build --pull --no-cache --target sandbox-base --load --tag "$$image" "$$dir/context"; \
		docker run --rm -i --network none --user 1000 --entrypoint /opt/penelope/drawer-venv/bin/python \
			"$$image" -IB - /opt/penelope/models/isnet-anime.onnx probe < packages/drawer/image/cutout.py

.PHONY: verify-sandbox-base
verify-sandbox-base: ## Pull both platforms of DIGEST and compare their labels with REVISION and the local base inputs.
	bash .github/scripts/verify-sandbox-base.sh

.PHONY: check-sandbox-update
check-sandbox-update: ## Compare two uncached sandbox builds against DIGEST and exercise rendering as UID 1000.
	bash .github/scripts/check-sandbox-update.sh

# The Web UI over a mock of the backend, rebuilt as its files change
# (packages/web/dev.ts). Nothing in CI calls it.
.PHONY: web-dev
web-dev: node_modules/.package-lock.json ## Serve the Web UI over a mock backend at 127.0.0.1:5173 (PORT=), rebuilt on change. Pick a scene with ?scene=<name>.
	$(NPM) run dev --workspace=@penelope/web

# The house's screen over the real house server with made-up residents
# (packages/house-web/dev.ts). Nothing in CI calls it.
.PHONY: house-web-dev
house-web-dev: node_modules/.package-lock.json ## Serve the house's screen over a made-up house at 127.0.0.1:5174 (PORT=), rebuilt on change.
	$(NPM) run dev --workspace=@penelope/house-web

##@ Check

# gofmt is given the module's package directories rather than `.`, so that it
# skips what go.mod ignores (node_modules/ and packages/).
.PHONY: fmt
fmt: ## Format the Go source.
	$(GO) fmt ./...

.PHONY: fmt-check
fmt-check: ## Fail if any Go file is not gofmt'd.
	@unformatted="$$(gofmt -l $$($(GO) list -f '{{.Dir}}' ./...))"; \
	if [ -n "$$unformatted" ]; then \
		echo "Not gofmt'd. Run \`make fmt\`:"; \
		echo "$$unformatted" | sed 's/^/  /'; \
		exit 1; \
	fi

.PHONY: vet
vet: ## Run go vet over every package.
	$(GO) vet ./...

# There is no TypeScript linter yet: the type check catches what has gone
# wrong so far. Add one when a class of mistake it would catch shows up.
.PHONY: typecheck
typecheck: node_modules/.package-lock.json ## Type-check every npm workspace.
	$(NPM) run typecheck

.PHONY: lint
lint: compat-expiry boundaries adr-ledger resident-docs swift-contract ## Run golangci-lint and check compat marks, boundaries, the ADR ledger, resident docs and the app's contract.
	$(GO) tool golangci-lint run ./...

# A compatibility branch carries the version it may be removed after
# (ADR-0109). The latest release is read from the tags, so a checkout needs
# them.
.PHONY: compat-expiry
compat-expiry: ## Fail if a compat mark's version has been released, or a mark cannot be read.
	bash .github/scripts/check-compat-expiry.sh

# The lines ADR-0108 draws between the parts, and the direction of the
# packages' dependencies, whose table is in the script (docs/architecture.md).
.PHONY: boundaries
boundaries: ## Fail if a package crosses a line between the parts or depends in a direction the table does not have.
	node .github/scripts/check-boundaries.mjs

.PHONY: resident-docs
resident-docs: ## Check skill lengths and show lines shared across documents.
	node .github/scripts/check-resident-docs.mjs

.PHONY: adr-ledger
adr-ledger: ## Fail if docs/adr/README.md, the ADRs' Status and their Supersedes marks disagree.
	node .github/scripts/check-adr-ledger.mjs

# The iPhone app cannot import the TypeScript, so the limits and the house's
# error words it takes from the contract are written out as Swift.
.PHONY: swift-contract
swift-contract: ## Fail if apple/.../ContractData.swift is not what packages/contract/scripts/swift-contract.ts writes.
	node packages/contract/scripts/swift-contract.ts --check

.PHONY: lint-fix
lint-fix: ## Run golangci-lint and apply the fixes it can make itself.
	$(GO) tool golangci-lint run --fix ./...

.PHONY: vuln
vuln: ## Report known vulnerabilities in the code paths the Go module calls.
	$(GO) tool govulncheck ./...

##@ Test

.PHONY: test
test: test-go test-ts test-eval test-renovate test-sandbox-base test-release test-compat test-boundaries test-adr-ledger test-resident-docs test-deploy ## Unit tests, Renovate extraction, the plan of the release without a person, the checks of make lint and deployment example checks. Need nothing but the toolchains.

.PHONY: test-eval
test-eval: node_modules/.package-lock.json ## Check the eval's OAuth refresh with a fake response.
	node --test eval/runtime.test.ts

.PHONY: test-renovate
test-renovate: ## Check the sandbox tools' Renovate extraction and release tag formats.
	node --test .github/scripts/renovate-tools.test.mjs

.PHONY: test-sandbox-base
test-sandbox-base: ## Check when sandbox base inputs require a new publication.
	node --test .github/scripts/sandbox-base.test.mjs

.PHONY: test-release
test-release: ## Check which bot changes the release without a person releases, on a throwaway git repository.
	node --test .github/scripts/plan-release.test.mjs

.PHONY: test-compat
test-compat: ## Check when the compat marks' check fails, on a throwaway git repository.
	node --test .github/scripts/check-compat-expiry.test.mjs

.PHONY: test-boundaries
test-boundaries: ## Check when the check of the lines between the parts fails, on throwaway packages.
	node --test .github/scripts/check-boundaries.test.mjs

.PHONY: test-resident-docs
test-resident-docs: ## Test resident document checks with a fake pi.
	node --test .github/scripts/resident-docs.test.mjs

.PHONY: test-adr-ledger
test-adr-ledger: ## Check when the check of the ADR ledger fails, on a throwaway docs/adr/.
	node --test .github/scripts/check-adr-ledger.test.mjs

# The Kubernetes example (deploy/kubernetes/) has to stay buildable by
# kustomize; go test ./... checks that its settings agree with each other.
# The backup decision and the tool to migrate natsumi's schedules are checked here too.
.PHONY: test-deploy
test-deploy: ## Build the Kubernetes example and migrate Pod, and test the backup and migrate tools.
	$(GO) tool kustomize build deploy/kubernetes/example > /dev/null
	$(GO) tool kustomize build deploy/kubernetes/migrate > /dev/null
	node --test deploy/kubernetes/migrate/move-schedules.test.mjs deploy/kubernetes/components/backup/select-backup.test.mjs

.PHONY: test-go
test-go: ## Unit tests of the Go module.
	$(GO) test ./...

.PHONY: test-ts
test-ts: node_modules/.package-lock.json ## Unit tests of every npm workspace, with node --test.
	$(NPM) test

# The tests behind the netns build tag redirect real connections with
# iptables, so they need root. They run, through sudo, in a network namespace
# of their own that is thrown away afterwards.
.PHONY: test-netns
test-netns: ## Go tests that redirect with iptables. Need root (through sudo); run in a network namespace of their own.
	mkdir -p bin/netns
	for pkg in $(NETNS_PKGS); do \
		$(GO) test -c -tags netns -o "bin/netns/$$(basename "$$pkg").test" "$$pkg"; \
	done
	$(SUDO) unshare --net sh -eu -c 'ip link set lo up; for pkg in $(NETNS_PKGS); do t="bin/netns/$${pkg##*/}.test"; echo "== $$t"; "$$t" -test.count=1; done'

# What only a browser can tell of the two screens: the widths of the Web UI
# over a stub of the backend (packages/web/browser/), and the focus, the
# layout and the comings and goings of the house's screen over the real house
# server (packages/house-web/browser/). happy-dom lays nothing out. It needs a
# Chromium or Chrome, given as CHROMIUM, so `make test` never runs it.
.PHONY: test-browser
test-browser: node_modules/.package-lock.json ## Check the Web UI, house screen and widget preview in Chromium. Needs CHROMIUM=<path to chrome>.
	$(NPM) run build --workspace=@penelope/web --workspace=@penelope/house-web
	$(NPM) run build-preview --workspace=@penelope/sandbox-tools
	CHROMIUM="$(CHROMIUM)" $(NPM) run test-browser --workspace=@penelope/web --workspace=@penelope/house-web --workspace=@penelope/sandbox-tools

# The end-to-end test lays the four containers of the Pod out with Docker
# Compose, with fakes for the model and GitHub, and drives them from the UI's
# API (e2e/README.md). It needs Docker, so `make test` never runs it.
.PHONY: e2e
e2e: images node_modules/.package-lock.json ## Run the Pod end to end with Docker Compose and fakes. Needs Docker.
	PENELOPE_E2E_TAG="$(VERSION)" $(NPM) run e2e --workspace=@penelope/e2e

include apple/Makefile

##@ Housekeeping

.PHONY: tidy
tidy: ## Tidy go.mod and go.sum.
	$(GO) mod tidy

.PHONY: clean
clean: ## Remove build artifacts.
	rm -rf bin packages/*/dist apple/build apple/PenelopeCore/.build
