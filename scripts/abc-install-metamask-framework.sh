#!/usr/bin/env bash
set -euo pipefail
forge install MetaMask/delegation-framework@v1.3.0 --no-commit
git -C lib/delegation-framework submodule update --init --recursive
test "$(git -C lib/delegation-framework describe --tags --exact-match)" = "v1.3.0"
