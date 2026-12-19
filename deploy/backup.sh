#!/bin/sh
# Daily backup of the appraisal database. Keeps 30 days.
# Install: sudo crontab -e  then add:  15 2 * * * /opt/atsr-appraisal/deploy/backup.sh
set -e
SRC=/opt/atsr-appraisal/data/appraisal.db
DEST=/var/backups/atsr-appraisal
mkdir -p "$DEST"
STAMP=$(date +%Y-%m-%d)
sqlite3 "$SRC" ".backup '$DEST/appraisal-$STAMP.db'"
find "$DEST" -name 'appraisal-*.db' -mtime +30 -delete
