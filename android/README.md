# Build the Android installer

The APK bundles the same graph engine, interface and sample records as the web app. Android provides the document and contact pickers, a file destination for exports, and a system-browser return path for Solid sign-in.

Install Python 3.9+, JDK 17+ and Android SDK Platform 36 with Build Tools 36.0.0 or later. Set `ANDROID_HOME` to the SDK and `JAVA_HOME` to the JDK, then run from the project root:

~~~sh
python3 android/build.py --platform android-36 --build-tools 36.0.0
adb install -r android/build/Personal-Graph.apk
~~~

On Windows, use `py -3` in place of `python3`. Omitting the two version flags selects the highest locally installed stable platform and build tools. `--out PATH` changes the output file. The build aligns the APK, signs it, verifies the signature and prints its SHA-256 digest.

**Updates need the same signing key.** The first local build creates `android/.local-signing/`. Back up this directory privately. For an existing keystore, set `GRAPH_KEYSTORE`, `GRAPH_KEY_ALIAS` and `GRAPH_STORE_PASS`; `GRAPH_KEY_PASS` is optional when both passwords match. Local signing files are gitignored. A fresh key creates an independent build that cannot update a previously installed copy signed with another key.

The downloadable 0.1.0 installer uses application ID `io.github.jundahuang9123.personalgraph` and signing certificate SHA-256 `236a5ad2be494f3abd0b9f8e66fba82788a250aca835adbc442ef4e43a407269`. The app supports Android 8+ with a current WebView. For a registered native Solid client, its callback URI is `io.github.jundahuang9123.personalgraph:/oauth2redirect`.
