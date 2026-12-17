# PC Control Plane

A Windows hardware dashboard with a local, read-only monitor. The monitor detects the current computer's CPU, RAM, graphics adapters, dedicated memory, physical disks and mounted volumes. It starts without a saved hardware profile. Missing readings stay unavailable. The first successful inventory in the open window is the reference for detecting devices that disappear.

## Run the monitor

Use Windows x64, Node.js 22 or later and 64-bit Python 3.11 or later. The collector looks for current-user Python installations and then checks PATH. To choose an interpreter, set `PCP_PYTHON` to the full path of a trusted local `python.exe`.

Run `node server/monitor.js` and open http://127.0.0.1:8792 on this computer. Stop the process before switching to the tray version.

## Build the Windows tray app

Install Node.js in the standard Program Files location. The desktop build also needs the .NET SDK, .NET Framework 4.8 and Microsoft Edge WebView2 Runtime. In Command Prompt, from the repository root, run

```bat
dotnet publish monitor\Monitor.csproj -c Release -o "%LOCALAPPDATA%\Programs\PC Control Plane"
"%LOCALAPPDATA%\Programs\PC Control Plane\PC Control Plane.exe" --shortcuts
```

Open **PC Control Plane** from the desktop or Start menu. The tray menu offers automatic startup. The optional shortcut command preserves existing links to other installations. Closing the window hides the app. Exiting the tray leaves the local monitor process running. Before updating, exit the app and stop its monitor or sign out. Keep local data and WebView profiles on the same PC.

## Limits

The monitor serves local readings and rejects control requests. The legacy control engine stays blocked at startup. Privileged adapters, hardware tuning, automatic repairs and signed installers are outside this preview. See [Desktop Comfort](https://github.com/edwardjones3976/desktop-comfort) for the independent theme and warmth app.

## Validate the Source

Use Node.js 22 or newer. The default checks use Node's built-in tools and do not
require dependency installation or Windows adapter execution:

```sh
npm test
npm run check
```

The check command creates an ignored local data directory. The public test list is
explicit; do not glob-run other legacy tests or invoke privileged adapters.
Browser fixtures need a separately installed Playwright package and browser;
inspect their configuration before running them. Browser tests use mock data and
are not proof of hardware control.

## Documentation

- [Architecture and feature status](docs/architecture.html)
- [Privacy and publication boundaries](docs/privacy.html)
- [Development and validation](docs/development.html)
- [Frontend verification scope](docs/frontend-verification.html)
- [Security reporting](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)

## License

Original project code is under the [MIT License](LICENSE).
Third-party components retain their respective licenses. No vendor tools or
proprietary binaries are bundled. Privacy sanitization is a best-effort review,
not a guarantee that arbitrary future contributions contain no sensitive data.
