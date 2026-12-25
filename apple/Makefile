##@ iPhone app

.PHONY: apple-test
apple-test: ## Unit tests of the iPhone app's core and, on macOS, camera depth and notification decryption.
	swift test --package-path apple/PenelopeCore
ifeq ($(shell uname -s),Darwin)
	swift test --package-path apple/PenelopeDepth
	swift test --package-path apple/PenelopePush
endif

# The Xcode runner is on Apple silicon, so CI does not need an Intel slice.
# The pinned A2UI schema generator needs plugin trust on a fresh runner.
.PHONY: apple-build
apple-build: ## Build the iPhone app for the arm64 simulator, unsigned. Needs macOS with Xcode.
	xcodebuild build -skipPackagePluginValidation -disableAutomaticPackageResolution -project apple/Penelope.xcodeproj -scheme PenelopePhone \
		-destination 'generic/platform=iOS Simulator' -derivedDataPath apple/build \
		ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO
