import * as assert from "assert";
import { escapeXmlAttribute } from "../../utils/xml";

suite("escapeXmlAttribute", () => {
	test("escapes XML-sensitive characters", () => {
		assert.strictEqual(
			escapeXmlAttribute(`research & notes <"draft">'s.txt`),
			"research &amp; notes &lt;&quot;draft&quot;&gt;'s.txt"
		);
	});

	test("escapes whitespace that attribute normalization would alter", () => {
		assert.strictEqual(escapeXmlAttribute("a\tb\nc\rd"), "a&#9;b&#10;c&#13;d");
	});

	test("leaves ordinary paths unchanged", () => {
		assert.strictEqual(escapeXmlAttribute("src/commands/copySelected.ts"), "src/commands/copySelected.ts");
	});

	test("escapes literal entity-like text so it round-trips", () => {
		assert.strictEqual(escapeXmlAttribute("a&amp;b"), "a&amp;amp;b");
	});
});
