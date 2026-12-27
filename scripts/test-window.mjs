export async function firstTestWindow(application) {
	const window = await application.firstWindow();
	if (process.argv.includes("--background")) {
		await application.evaluate(({ BrowserWindow }) => {
			for (const win of BrowserWindow.getAllWindows()) {
				win.webContents.setBackgroundThrottling(false);
				win.hide();
			}
		});
	}
	return window;
}
