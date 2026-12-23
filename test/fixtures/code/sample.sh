#!/bin/sh
# Prints a receipt.
set -e
name=${1:-"it's me"}
count=$# rest=${name#it}
if [ "$count" -gt 2 ]; then
  echo "too many: $count
  on two lines" >&2
fi
cat <<-TEXT | tr a-z A-Z
	don't stop here # not a comment
	TEXT
for f in *.txt; do echo it\'s "$f"; done # last
