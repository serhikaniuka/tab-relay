#!/bin/bash -l
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"
claude --continue -p "$(cat TASK7.md)" --dangerously-skip-permissions --output-format stream-json --verbose > claude7.log 2>&1
echo "EXIT $?" >> claude7.log
