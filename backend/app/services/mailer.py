"""Outgoing e-mail over SMTP. Any relay works (Gmail app password, Resend, Brevo, Mailgun);
without SMTP_HOST nothing is sent and callers report that mail is not configured."""

import asyncio
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

from app.core.config import settings


class MailNotConfigured(RuntimeError):
    pass


@dataclass
class Attachment:
    filename: str
    mime_type: str
    content: bytes


def configured() -> bool:
    cfg = settings()
    return bool(cfg.smtp_host and (cfg.smtp_from or cfg.smtp_user))


def build(to: str, subject: str, text: str, html: str | None = None,
          attachments: list[Attachment] = (), reply_to: str | None = None) -> EmailMessage:
    cfg = settings()
    message = EmailMessage()
    message["From"] = cfg.smtp_from or cfg.smtp_user
    message["To"] = to
    message["Subject"] = subject
    message["Date"] = formatdate(localtime=True)
    sender = cfg.smtp_from or cfg.smtp_user
    message["Message-ID"] = make_msgid(
        domain=sender.rsplit("@", 1)[-1].strip("> ") if "@" in sender else None)
    if reply_to:
        message["Reply-To"] = reply_to
    message.set_content(text)
    if html:
        message.add_alternative(html, subtype="html")
    for a in attachments:
        main, _, sub = a.mime_type.partition("/")
        message.add_attachment(a.content, maintype=main, subtype=sub or "octet-stream",
                               filename=a.filename)
    return message


def send(message: EmailMessage) -> None:
    """Deliver one message; raises MailNotConfigured or the SMTP error."""
    cfg = settings()
    if not configured():
        raise MailNotConfigured("SMTP is not configured")
    context = ssl.create_default_context()
    if cfg.smtp_security == "ssl":
        server = smtplib.SMTP_SSL(cfg.smtp_host, cfg.smtp_port, timeout=20, context=context)
    else:
        server = smtplib.SMTP(cfg.smtp_host, cfg.smtp_port, timeout=20)
    with server:
        if cfg.smtp_security == "starttls":
            server.starttls(context=context)
        if cfg.smtp_user:
            server.login(cfg.smtp_user, cfg.smtp_password)
        server.send_message(message)


async def send_async(message: EmailMessage) -> None:
    await asyncio.to_thread(send, message)
