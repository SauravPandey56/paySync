import { NOTIFICATION_TYPES, safeRequest, type NotificationType } from "@paysync/core";
import type { WorkerContext } from "./context.js";

/** Sends one alert by email and Slack. The claim on `sentAt` stops a repeated job from alerting twice. */
export async function sendNotification({ db, box, env, sendMail, log }: WorkerContext, id: string): Promise<void> {
  const { count } = await db.notification.updateMany({ where: { id, sentAt: null }, data: { sentAt: new Date() } });
  if (count === 0) return;
  const notification = await db.notification.findUniqueOrThrow({ where: { id } });
  const { tenantId } = notification;
  const type = notification.type as NotificationType;
  const [tenant, preference] = await Promise.all([db.tenant.findUniqueOrThrow({ where: { id: tenantId } }), db.notificationPreference.findUnique({ where: { tenantId_type: { tenantId, type } } })]);
  const link = notification.link ? `${env.APP_URL}${notification.link}` : env.APP_URL;
  const text = `${notification.body}\n\n${link}`;

  const tasks: Array<Promise<unknown>> = [];
  if (preference?.email ?? NOTIFICATION_TYPES[type].email) {
    const recipients = await db.user.findMany({ where: { disabledAt: null, emailVerifiedAt: { not: null }, memberships: { some: { tenantId, role: { in: ["OWNER", "ADMIN"] } } } }, select: { email: true } });
    tasks.push(...recipients.map(({ email }) => sendMail({ to: email, subject: `[${tenant.name}] ${notification.title}`, text })));
  }
  if ((preference?.slack ?? true) && tenant.slackWebhookEnc) {
    // Slack reads <, > and & as markup.
    const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    tasks.push(safeRequest({
      url: box.open(tenant.slackWebhookEnc, `slack:${tenantId}`), method: "POST", headers: { "content-type": "application/json" }, timeoutMs: 10_000, maxResponseBytes: 1024, allowPrivate: env.ALLOW_PRIVATE_DESTINATIONS,
      body: JSON.stringify({ text: `*${escape(notification.title)}*\n${escape(text)}` }),
    }).then((response) => { if (response.status !== 200) throw new Error(`Slack answered HTTP ${response.status}`); }));
  }
  const failures = (await Promise.allSettled(tasks)).filter((result) => result.status === "rejected");
  // Email was already retried per recipient. Trying the whole alert again would repeat it for everyone else.
  for (const failure of failures) log.error({ err: failure.reason, notificationId: id }, "notification channel failed");
}
