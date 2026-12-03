# Personal Graph

Build a private, on-device graph from contacts, invitations and email headers. Select a person to see related messages, events and places, then expand a relationship to see the records behind it. The optional Solid publisher writes a reviewed RDF snapshot to your own pod.

## Windows and Linux with Docker

Use Docker Desktop in Linux-container mode on Windows, or Docker Engine with Compose on Linux. From the cloned or extracted repository, run:

```sh
docker compose up --build -d
```

Open [Personal Graph](http://127.0.0.1:4317/) and select **Try the sample graph**. Open **Robin Marin → repeatedly invited with Sam Rivers** to see two supporting workshop invitations.

Drop `.vcf`, `.ics` or `.eml` files into `imports/`, or use **Import files** in the app. Docker mounts the folder read-only. Edits and deletions there update the graph while the container is running. To watch another folder, set `GRAPH_SOURCES` in a local `.env` file, for example `GRAPH_SOURCES=C:/Users/Alex/GraphSources`. Start Compose again to apply it.

`docker compose down` stops the app and keeps the SQLite database in the `graph-data` volume. The published port is available only on this computer.

## Android installer

**[Download Personal-Graph.apk](https://raw.githubusercontent.com/jundahuang9123/personal_knowledge_graph/main/dist/Personal-Graph.apk)** for Android 8 or later with an up-to-date Android System WebView. Open the APK on your phone and allow installation from the downloading app if Android asks. With USB debugging enabled, you can also run `adb install -r dist/Personal-Graph.apk`.

The app opens offline with its own local database. **Import files** opens Android’s document picker. **Sources → Pick contacts** imports one chosen email address. **Solid pod → Download .ttl** saves a graph through the system file picker. Clearing app storage or uninstalling removes the local graph. [Installer checksum](dist/Personal-Graph.apk.sha256)

## Publish to a Solid pod

1. Open **Solid pod**, enter your identity provider, and sign in. The Android app opens the system browser and returns to the app. If your provider requires a registered client, enter its client ID and register `io.github.jundahuang9123.personalgraph:/oauth2redirect` on Android or `http://127.0.0.1:4317/` for the default desktop setup. Android requires HTTPS access to the provider and pod.
2. Enter an existing writable container URL ending in `/`. For private data, choose a container with owner-only access. Select the fields you want, then choose **Preview Turtle → Publish reviewed snapshot**.
3. Each device writes its own `graph-<profile-id>.ttl`. To join matching entities across devices, use **Link entities across devices** and transfer the private key file directly between them. The default export includes relationships and opaque evidence IDs. Names, titles, dates and addresses are optional. Re-publish after removing a source to update the pod copy.

## Other ways to run

- **Native desktop:** With Node.js 22.13 or later, run `node desktop.mjs`. Optionally add `--watch PATH` for exports and `--mbox PATH` for a live Thunderbird mbox. Use `--data PATH` to choose the database directory. `node --test` runs the project tests.
- **Web or iPhone/iPad:** Serve the contents of `web/` over HTTPS. The browser edition stores data on that device and supports the same file imports and publisher.
- **Build the APK:** See [Android build instructions](android/README.md).

The graph distinguishes observed records from inferred links. A shared address stays ambiguous. A repeated co-invitation requires two distinct events. Mail bodies, attachments and Bcc headers are excluded. This prototype covers the sources listed above.
