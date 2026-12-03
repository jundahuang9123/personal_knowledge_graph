"""Build a signed, universal Android APK using the standard JDK and Android SDK."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import zipfile

ANDROID = Path(__file__).resolve().parent
ROOT = ANDROID.parent


def versioned_dir(parent, prefix=""):
    choices = [(tuple(map(int, name.split("."))), p) for p in parent.iterdir()
               if p.is_dir() and p.name.startswith(prefix)
               and re.fullmatch(r"\d+(\.\d+)*", name := p.name[len(prefix):])]
    if not choices:
        raise ValueError(f"No installed versions under {parent}")
    return max(choices)[1]


def tool(directory, name):
    for suffix in (".exe", ".bat", ".cmd", "") if os.name == "nt" else ("",):
        candidate = directory / (name + suffix)
        if candidate.is_file():
            return str(candidate)
    raise ValueError(f"{name} is missing from {directory}")


def local_signer(env):
    directory = ANDROID / ".local-signing"
    directory.mkdir(mode=0o700, exist_ok=True)
    key, password = directory / "signer.p12", directory / "password"
    if key.exists() != password.exists():
        raise ValueError("Restore the missing signing file in android/.local-signing before rebuilding.")
    if not key.exists():
        secret = secrets.token_urlsafe(36)
        with tempfile.TemporaryDirectory(dir=directory) as tmp:
            tmpkey = Path(tmp) / key.name
            env["GRAPH_LOCAL_SIGN_PASS"] = secret
            subprocess.run([tool(Path(env["JAVA_HOME"])/"bin", "keytool"), "-genkeypair", "-noprompt",
                            "-storetype", "PKCS12", "-keystore", str(tmpkey), "-alias", "personal-graph",
                            "-storepass:env", "GRAPH_LOCAL_SIGN_PASS", "-keypass:env", "GRAPH_LOCAL_SIGN_PASS",
                            "-keyalg", "RSA", "-keysize", "3072", "-validity", "10000",
                            "-dname", "CN=Personal Graph"], env=env, check=True)
            with password.open("x", encoding="utf-8") as f:
                os.chmod(password, 0o600)
                f.write(secret)
            tmpkey.chmod(0o600)
            tmpkey.replace(key)
    env["GRAPH_LOCAL_SIGN_PASS"] = password.read_text(encoding="utf-8").strip()
    return ["--ks", str(key), "--ks-key-alias", "personal-graph", "--ks-pass", "env:GRAPH_LOCAL_SIGN_PASS",
            "--key-pass", "env:GRAPH_LOCAL_SIGN_PASS"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ANDROID/"build"/"Personal-Graph.apk")
    parser.add_argument("--platform", help="Installed SDK directory, e.g. android-36")
    parser.add_argument("--build-tools", help="Installed build-tools version, e.g. 36.0.0")
    args = parser.parse_args()
    env = os.environ.copy()
    sdk_path = env.get("ANDROID_HOME") or env.get("ANDROID_SDK_ROOT")
    if not sdk_path or not env.get("JAVA_HOME"):
        raise ValueError("Set ANDROID_HOME and JAVA_HOME to your Android SDK and JDK 17+ directories.")
    sdk = Path(sdk_path)
    platform = sdk/"platforms"/args.platform if args.platform else versioned_dir(sdk/"platforms", "android-")
    tools = sdk/"build-tools"/args.build_tools if args.build_tools else versioned_dir(sdk/"build-tools")
    android_jar = str(platform/"android.jar")
    jbin = Path(env["JAVA_HOME"])/"bin"
    out = args.out.resolve()
    out.parent.mkdir(parents=True, exist_ok=True)

    def run(*cmd):
        subprocess.run([str(x) for x in cmd], env=env, check=True)

    with tempfile.TemporaryDirectory(prefix="personal-graph-build-", dir=out.parent) as tmp:
        work = Path(tmp)
        assets, resources, classes, dex = (work/p for p in ("assets","res","classes","dex"))
        for path in (assets, resources/"drawable-nodpi", classes, dex):
            path.mkdir(parents=True)
        shutil.copytree(ROOT/"web",assets/"app")
        shutil.copyfile(ROOT/"web/icon-192.png",resources/"drawable-nodpi/graph_icon.png")
        aapt = tool(tools,"aapt2")
        run(aapt,"compile","--dir",resources,"-o",work/"resources.zip")
        run(aapt,"link","-o",work/"unsigned.apk","-I",android_jar,"--manifest",ANDROID/"AndroidManifest.xml",
            "-A",assets,work/"resources.zip")
        run(tool(jbin,"javac"),"--release","8","-Xlint:-options","-encoding","UTF-8",
            "-classpath",android_jar,"-d",classes,*sorted((ANDROID/"src").rglob("*.java")))
        with zipfile.ZipFile(work/"classes.jar", "w") as archive:
            for file in sorted(classes.rglob("*.class")):
                archive.write(file, file.relative_to(classes))
        run(tool(tools,"d8"),"--release","--min-api","26","--lib",android_jar,"--output",dex,work/"classes.jar")
        with zipfile.ZipFile(work/"unsigned.apk","a") as archive:
            for file in sorted(dex.glob("*.dex")):
                archive.write(file,file.name)
        run(tool(tools,"zipalign"),"-f","4",work/"unsigned.apk",work/"aligned.apk")
        if env.get("GRAPH_KEYSTORE"):
            if not env.get("GRAPH_STORE_PASS") or not env.get("GRAPH_KEY_ALIAS"):
                raise ValueError("Set GRAPH_STORE_PASS and GRAPH_KEY_ALIAS for your existing GRAPH_KEYSTORE.")
            env.setdefault("GRAPH_KEY_PASS",env["GRAPH_STORE_PASS"])
            signer = ["--ks",env["GRAPH_KEYSTORE"],"--ks-key-alias",env["GRAPH_KEY_ALIAS"],
                      "--ks-pass","env:GRAPH_STORE_PASS","--key-pass","env:GRAPH_KEY_PASS"]
        else:
            signer = local_signer(env)
        run(tool(tools,"apksigner"),"sign","--v4-signing-enabled","false",*signer,"--out",work/"signed.apk",work/"aligned.apk")
        run(tool(tools,"apksigner"),"verify","--verbose","--print-certs",work/"signed.apk")
        run(tool(tools,"zipalign"),"-c","4",work/"signed.apk")
        (work/"signed.apk").replace(out)
    print(f"{hashlib.sha256(out.read_bytes()).hexdigest()}  {out.name}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
