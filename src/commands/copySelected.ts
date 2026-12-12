import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { MAX_COLLECTED_FILES, MAX_COPY_PAYLOAD_CHARS, MAX_PREVIEW_BYTES } from "../constants";
import { FileTreeProvider } from "../tree/FileTreeProvider";
import { countTokens } from "../services/tokenCounter";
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

export function registerCopySelectedCommand(
  context: vscode.ExtensionContext,
  fileTreeProvider: FileTreeProvider,
  resolveSelectedFiles: (
    fileTree: FileTreeProvider,
    root?: vscode.Uri
  ) => Promise<string[]>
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
      const absoluteFiles = (
        await resolveSelectedFiles(fileTreeProvider)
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

          for (const abs of files) {
            const workspaceRootUri = workspaceFolder?.uri ?? workspaceFolders[0].uri;
            const rel = path.relative(workspaceRootUri.fsPath, abs);
            const fileName = path.basename(rel);
            const xmlPath = rel.split(path.sep).join("/");
            const indent = isMultiRoot ? "    " : "  ";
            const fileAttrs = `name="${escapeXmlAttribute(fileName)}" path="${escapeXmlAttribute(xmlPath)}"`;

            try {
              const stats = await vscode.workspace.fs.stat(vscode.Uri.file(abs));
              if (stats.size > MAX_PREVIEW_BYTES) {
                xmlChunks.push(
                  `${indent}<file ${fileAttrs} truncated="true"/>`
                );
                continue;
              }
            } catch (statError) {
              console.error(
                `Error stating file ${abs} for XML generation:`,
                statError
              );
              xmlChunks.push(
                `${indent}<file ${fileAttrs} error="true" comment="Error checking file size"/>`
              );
              continue;
            }

            if (await isBinary(abs)) {
              xmlChunks.push(
                `${indent}<file ${fileAttrs} binary="true"/>`
              );
              continue;
            }

            let bytes: Uint8Array;
            try {
              bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(abs));
            } catch (readError) {
              console.error(
                `Error reading file ${abs} for XML generation:`,
                readError
              );
              xmlChunks.push(
                `${indent}<file ${fileAttrs} error="true" comment="Error reading file"/>`
              );
              continue;
            }
            const original = Buffer.from(bytes).toString("utf-8");
            const escaped = original.replaceAll("]]>", "]]]]><![CDATA[>");
            xmlChunks.push(`${indent}<file ${fileAttrs}><![CDATA[${escaped}]]></file>`);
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
      const tokenCount = await countTokens(absoluteFiles);
      await vscode.env.clipboard.writeText(xmlPayload);
      const limitNotice = absoluteFiles.length === MAX_COLLECTED_FILES
        ? ` File limit reached (${MAX_COLLECTED_FILES.toLocaleString()}).`
        : "";
      vscode.window.showInformationMessage(
        `Copied ${absoluteFiles.length} file${
          absoluteFiles.length === 1 ? "" : "s"
        } ` +
          `as XML (${tokenCount} estimated content tokens).${limitNotice}`
      );
    })
  );
}
