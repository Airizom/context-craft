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

suite('Tokenizer worker', function () {
	this.timeout(10000);

	test('interrupts active work and processes the next request in the extension host', async () => {
		const { tokenize, disposeTokenizer } = await import('../../services/tokenizer.js');
		const controller = new AbortController();
		try {
			assert.strictEqual(await tokenize('hello world'), 2);
			const active = tokenize('x'.repeat(64000), controller.signal);
			const queued = tokenize('hello world');
			controller.abort();
			assert.strictEqual(await active, 0);
			assert.strictEqual(await queued, 2);
		} finally {
			disposeTokenizer();
		}
	});
});
