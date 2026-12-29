#!/bin/sh
# A pre-v2 plugin helper: it does not know `Hello` and answers every line with an
# error. It records what the host sent in `<its own path>.log`. Tests run it
# through a symlink in a temporary folder, so the log lands there.
while IFS= read -r line; do
    printf '%s\n' "$line" >>"$0.log"
    printf '%s\n' '{"Error":{"message":"Invalid command: unknown variant"}}'
done
