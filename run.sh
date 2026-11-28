#!/bin/bash -l
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"
claude -p "$(cat TASK.md)" --dangerously-skip-permissions --output-format stream-json --verbose > claude.log 2>&1
echo "EXIT $?" >> claude.log
