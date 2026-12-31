#!/usr/bin/env bash
set -euo pipefail
forge install MetaMask/delegation-framework@bfbdf9795a976833ed2fa000baf42fbb83958b03 --no-commit
git -C lib/delegation-framework submodule update --init --recursive
test "$(git -C lib/delegation-framework rev-parse HEAD)" = "bfbdf9795a976833ed2fa000baf42fbb83958b03"
test "$(git -C lib/delegation-framework describe --tags --exact-match)" = "v1.3.0"
