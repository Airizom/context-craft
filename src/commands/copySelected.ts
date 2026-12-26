import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { MAX_COLLECTED_FILES, MAX_COPY_PAYLOAD_CHARS, MAX_PREVIEW_BYTES } from "../constants";
import { FileTreeProvider } from "../tree/FileTreeProvider";
import { cachedCount } from "../services/tokenCounter";
import { isBinary } from "../utils/binary";
import { escapeXmlAttribute } from "../utils/xml";

class PayloadLimitError extends Error {}

/**
 * Accumulates XML chunks while enforcing a cumulative size budget that covers
 * markup, escaped content, and line separators, so the final join can never
 * exceed the limit (or V8's maximum string length).
 */
class XmlPayloadBuilder {
  private readonly chunks: string[] = [];
  private length = 0;

  constructor(private readonly limit: number) {}

  push(chunk: string): void {
    const separatorLength = this.chunks.length === 0 ? 0 : os.EOL.length;
    const length = this.length + separatorLength + chunk.length;
    if (length > this.limit) {
      throw new PayloadLimitError();
    }
    this.chunks.push(chunk);
    this.length = length;
  }

  join(): string {
    return this.chunks.join(os.EOL);
  }
}

interface CopyEntry {
  xml: string;
  tokens: number | undefined;
}

async function readCopyEntry(abs: string, root: string, indent: string, metadata?: vscode.FileStat): Promise<CopyEntry> {
  const rel = path.relative(root, abs);
  const name = escapeXmlAttribute(path.basename(rel));
  const xmlPath = escapeXmlAttribute(rel.split(path.sep).join("/"));
  const tag = `${indent}<file name="${name}" path="${xmlPath}"`;
  const placeholder = (attrs: string) => ({ xml: `${tag} ${attrs}/>`, tokens: 0 });
  const uri = vscode.Uri.file(abs);
  let stats: vscode.FileStat;
  try {
    stats = metadata ?? await vscode.workspace.fs.stat(uri);
  } catch {
    return placeholder('error="true" comment="Error checking file size"');
  }
  if (stats.size > MAX_PREVIEW_BYTES) {
    return placeholder('truncated="true"');
  }

  let bytes: Uint8Array;
  try {
    bytes = await vscode.workspace.fs.readFile(uri);
  } catch {
    return placeholder('error="true" comment="Error reading file"');
  }
  if (bytes.length > MAX_PREVIEW_BYTES) {
    return placeholder('truncated="true"');
  }
  if (isBinary(bytes)) {
    return placeholder('binary="true"');
  }
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
  const escaped = text.replaceAll("]]>", "]]]]><![CDATA[>");
  const xml = `${tag}><![CDATA[${escaped}]]></file>`;
  // The status scan owns tokenization. Copy never queues or waits for worker jobs.
  return { xml, tokens: bytes.length === stats.size ? cachedCount(abs, stats) : undefined };
}

export function registerCopySelectedCommand(
  context: vscode.ExtensionContext,
  fileTreeProvider: FileTreeProvider,
  resolveSelectedFiles: typeof import("../selection/selectionResolver").resolveSelectedFiles
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("contextCraft.copySelected", async () => {
      const workspaceFolders = vscode.workspace.workspaceFolders;
      if (!workspaceFolders || workspaceFolders.length === 0) {
        vscode.window.showWarningMessage(
          "No workspace folder open. Cannot copy selected files."
        );
        return;
      }
      const metadata = new Map<string, vscode.FileStat>();
      const absoluteFiles = (
        await resolveSelectedFiles(fileTreeProvider, metadata)
      ).sort();

      if (absoluteFiles.length === 0) {
        vscode.window.showInformationMessage("No non-ignored files resolved.");
        return;
      }

      const isMultiRoot = workspaceFolders.length > 1;

      // Group files by workspace folder if multi-root
      const filesByWorkspace = new Map<string, string[]>();
      for (const abs of absoluteFiles) {
        const fileUri = vscode.Uri.file(abs);
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(fileUri);
        const workspaceKey = workspaceFolder?.uri.fsPath ?? workspaceFolders[0].uri.fsPath;
        if (!filesByWorkspace.has(workspaceKey)) {
          filesByWorkspace.set(workspaceKey, []);
        }
        filesByWorkspace.get(workspaceKey)!.push(abs);
      }

      let tokenCount: number | undefined = 0;
      const xmlChunks = new XmlPayloadBuilder(MAX_COPY_PAYLOAD_CHARS);
      try {
        xmlChunks.push("<code_files>");

        for (const [workspaceKey, files] of filesByWorkspace) {
          const workspaceFolder = workspaceFolders.find(ws => ws.uri.fsPath === workspaceKey);
          const workspaceName = workspaceFolder?.name ?? path.basename(workspaceKey);

          // Add workspace grouping only for multi-root
          if (isMultiRoot) {
            xmlChunks.push(`  <workspace name="${escapeXmlAttribute(workspaceName)}" path="${escapeXmlAttribute(workspaceKey)}">`);
          }

          // Limit buffered content and commit each batch in sorted order.
          const indent = isMultiRoot ? "    " : "  ";
          const batchSize = 8;
          for (let start = 0; start < files.length; start += batchSize) {
            const batch = files.slice(start, start + batchSize);
            const entries = await Promise.all(batch.map(abs => readCopyEntry(abs, workspaceKey, indent, metadata.get(abs))));
            for (const { xml, tokens } of entries) {
              xmlChunks.push(xml);
              tokenCount = tokenCount === undefined || tokens === undefined ? undefined : tokenCount + tokens;
            }
          }

          // Close workspace tag only for multi-root
          if (isMultiRoot) {
            xmlChunks.push(`  </workspace>`);
          }
        }

        xmlChunks.push("</code_files>");
      } catch (error) {
        if (error instanceof PayloadLimitError) {
          vscode.window.showWarningMessage(
            `Selection is too large to copy: the XML payload would exceed ${MAX_COPY_PAYLOAD_CHARS.toLocaleString()} characters. ` +
              "Select fewer files and try again. The clipboard was not changed."
          );
          return;
        }
        throw error;
      }
      const xmlPayload = xmlChunks.join();
      const estimate = tokenCount === undefined ? "token estimate unavailable" : `${tokenCount} estimated content tokens`;
      await vscode.env.clipboard.writeText(xmlPayload);
      const limitNotice = absoluteFiles.length === MAX_COLLECTED_FILES
        ? ` File limit reached (${MAX_COLLECTED_FILES.toLocaleString()}).`
        : "";
      vscode.window.showInformationMessage(
        `Copied ${absoluteFiles.length} file${
          absoluteFiles.length === 1 ? "" : "s"
        } ` +
          `as XML (${estimate}).${limitNotice}`
      );
    })
  );
}
