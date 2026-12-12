import * as assert from 'assert';
import * as vscode from 'vscode';

const EXTENSION_ID = 'airizom.context-craft';

suite('Extension Host Smoke Test', function () {
	this.timeout(20000);

	test('Context Craft activates successfully', async function () {
		const extension = vscode.extensions.getExtension(EXTENSION_ID);
		assert.ok(extension, `Extension ${EXTENSION_ID} should be installed in the test host`);

		await extension.activate();

		assert.strictEqual(extension.isActive, true, 'Extension should be active after activate()');
	});
});
