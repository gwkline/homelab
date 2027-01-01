# Personal knowledge on the NAS

The personal corpus lives on `gkline-desktop` at `/srv/nas/files/personal-knowledge`. The Mac reaches that host only through the Samba share `[Files]` (`path = /srv/nas/files`, user `gkline`, UID/GID 1000), mounted at `/Volumes/Files`. The cluster publishes the tree. The Mac only copies iMessage.

## Layout

```
/srv/nas/files/personal-knowledge/
  corpus/                 markdown and text the CronJob publishes
  raw/imessage/chat.db    snapshot copied from the Mac
```

The publish CronJob creates that directory if it is missing and chowns it to UID/GID 1000. The publisher runs as 1000:1000 so it can read files the share creates with mode 0600. The Mac seed writes the current corpus into `/Volumes/Files/personal-knowledge/corpus`.

## Mac install

The Mac needs Full Disk Access for `/bin/sh` or for the sqlite3 binary launchd runs, otherwise `chat.db` is unreadable. Mount the Files share and use `/Volumes/Files/personal-knowledge`.

1. Copy this directory onto the Mac, or use a checkout of this repo.
2. Seed the current corpus once:

   ```sh
   PERSONAL_KNOWLEDGE_ROOT=/path/to/current/corpus \
   PERSONAL_KNOWLEDGE_NAS=/Volumes/Files/personal-knowledge \
     sh tools/personal-knowledge/seed-corpus.sh
   ```

3. Edit `com.gwkline.personal-imessage.plist`: replace `REPLACE_WITH_REPO`. `PERSONAL_KNOWLEDGE_NAS` is `/Volumes/Files/personal-knowledge`.
4. Install the launchd job:

   ```sh
   cp tools/personal-knowledge/com.gwkline.personal-imessage.plist \
     ~/Library/LaunchAgents/com.gwkline.personal-imessage.plist
   launchctl bootstrap gui/$(id -u) \
     ~/Library/LaunchAgents/com.gwkline.personal-imessage.plist
   ```

The job runs daily at 08:20 local time and copies a sqlite backup of `~/Library/Messages/chat.db`. The cluster CronJob runs at 08:36 America/New_York, extracts iMessage markdown, and publishes the corpus.

`tools/kb_ingest.py` and `tools/kb_enrich.py` are not in this repository. Seed the markdown they already wrote. New iMessage days are extracted by the cluster. Gmail extraction stays off until `deploy/executor` is deployed; already-written email markdown still publishes.
