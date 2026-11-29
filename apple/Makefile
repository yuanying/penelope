##@ iPhone app

.PHONY: apple-test
apple-test: ## Unit tests of the iPhone app's core and, on macOS, notification decryption.
	swift test --package-path apple/PenelopeCore
ifeq ($(shell uname -s),Darwin)
	swift test --package-path apple/PenelopePush
endif

.PHONY: apple-build
apple-build: ## Build the iPhone app for the simulator, unsigned. Needs macOS with Xcode.
	xcodebuild build -project apple/Penelope.xcodeproj -scheme PenelopePhone \
		-destination 'generic/platform=iOS Simulator' -derivedDataPath apple/build \
		CODE_SIGNING_ALLOWED=NO
