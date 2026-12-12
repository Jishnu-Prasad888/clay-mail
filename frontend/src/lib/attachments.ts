import type { Attachment, AttachmentInput, Message } from '../domain';
import { fileToBase64 } from './ipc';

/** How much a message can carry; the backend enforces the same. */
export const MAX_ATTACHMENTS = 25 * 1024 * 1024;

/** Reads picked files, as far as they fit next to the current ones. */
export async function readFiles(
  files: readonly File[],
  current: readonly AttachmentInput[],
): Promise<{ added: AttachmentInput[]; error?: string }> {
  let total = current.reduce((n, a) => n + (a.size ?? 0), 0);
  const added: AttachmentInput[] = [];
  for (const file of files) {
    total += file.size;
    if (total > MAX_ATTACHMENTS)
      return { added, error: 'Attachments must add up to 25 MB or less.' };
    try {
      added.push({
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        data: await fileToBase64(file),
      });
    } catch {
      // A folder, or a file that is gone.
      return { added, error: `${file.name} couldn’t be read.` };
    }
  }
  return { added };
}

/**
 * The files of a message. Invitations carry the same invite.ics as the
 * calendar part and as an attachment; each file is listed once.
 */
export function filesOf(message: Message): Attachment[] {
  return message.attachments.filter(
    (a, i, all) =>
      !a.inline &&
      all.findIndex(
        (b) => !b.inline && b.filename === a.filename && b.size === a.size,
      ) === i,
  );
}

/** Refers to the files of a message, to send them along without a download. */
export function attachmentRefs(message: Message): AttachmentInput[] {
  return filesOf(message).map((a) => ({
    name: a.filename,
    mimeType: a.mimeType,
    size: a.size,
    accountId: message.accountId,
    messageId: message.id,
    attachmentId: a.id,
  }));
}
