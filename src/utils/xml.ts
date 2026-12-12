/**
 * Escapes a value for safe interpolation inside a double-quoted XML attribute.
 * Apostrophes are left as-is: they are legal inside double quotes.
 */
export function escapeXmlAttribute(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/\t/g, "&#9;")
		.replace(/\n/g, "&#10;")
		.replace(/\r/g, "&#13;");
}
