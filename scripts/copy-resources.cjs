const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const resourcesSource = path.join(root, 'resources');
const webviewSource = path.join(root, 'webview', 'dist');
const resourcesDestination = path.join(root, 'dist', 'src', 'resources');
const webviewDestination = path.join(root, 'dist', 'src', 'webview');

if (!fs.existsSync(resourcesSource)) {
  throw new Error(`Required extension resources directory is missing: ${resourcesSource}`);
}
if (!fs.existsSync(webviewSource, { recursive: true })) {
  throw new Error(`Vite webview build is missing: ${webviewSource}. Run npm run build:webview first.`);
}
fs.cpSync(resourcesSource, resourcesDestination, { recursive: true, force: true });
fs.cpSync(webviewSource, webviewDestination, { recursive: true, force: true });
process.stdout.write(`Copied extension resources to ${resourcesDestination}\n`);
process.stdout.write(`Copied React webview to ${webviewDestination}\n`);
