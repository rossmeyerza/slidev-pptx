import { AuthService } from "../auth/auth.js";
import { Mailer, type MailMessage } from "../auth/mailer.js";
import { type ServiceLogger } from "../core/logger.js";

export function viewEmail(visitor: { name: string; email: string }, deckTitle: string): MailMessage {
  return {
    to: '',
    subject: `${visitor.name} opened your deck "${deckTitle}"`,
    text: `${visitor.name} (${visitor.email}) opened the shared deck "${deckTitle}" for the first time.\n\n— Deckhand`,
  };
}

export function editEmail(visitor: { name: string; email: string }, deckTitle: string, instruction: string): MailMessage {
  return {
    to: '',
    subject: `${visitor.name} edited your deck "${deckTitle}"`,
    text: `${visitor.name} (${visitor.email}) made an edit via your share link to "${deckTitle}".\n\n"${instruction}"\n\n— Deckhand`,
  };
}

export async function notifyDeckOwner(
  auth: AuthService,
  mailer: Mailer,
  logger: ServiceLogger,
  ownerUserId: string | undefined,
  message: MailMessage,
): Promise<void> {
  try {
    if (!ownerUserId) return;
    const owner = await auth.getUserById(ownerUserId);
    if (!owner?.email) return;
    message.to = owner.email;
    const result = await mailer.send(message);
    if (result.deliveryError) {
      logger.warn({ deliveryError: result.deliveryError, to: owner.email }, 'owner notification failed');
    }
  } catch (error) {
    logger.warn({ error: String(error) }, 'notification error');
  }
}
