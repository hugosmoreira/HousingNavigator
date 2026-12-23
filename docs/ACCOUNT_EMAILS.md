# Account emails

Supabase Auth sends three emails for us: confirm sign-up, reset password and
invitation. The design and links live in `supabase/templates/`. Supabase does
not read that folder: the settings below are entered in its dashboard, and the
files are the reviewed source to paste from.

## How the links work

Each email links to our own site with a one-time token:

| Email | Page | `type` |
|---|---|---|
| Confirm sign-up | `/auth/confirm` | `email` |
| Reset password | `/reset-password` | `recovery` |
| Invitation | `/reset-password` | `invite` |

The page redeems the token only when the person presses the button, in a
memory-only client (`src/lib/accountEmailLinks.ts`). Links therefore work on any
device, mail scanners cannot use them up, and a crafted link cannot sign a
visitor in to another account. The person signs in normally afterwards.

An account with two-factor sign-in must enter a code to set a new password.

## Supabase dashboard settings

Deploy the site first, so the pages exist before an email links to them.

1. **Authentication > URL Configuration**
   - Site URL: `https://housingnavigator.us` (no trailing slash; the templates add the path)
   - Redirect URLs: `https://housingnavigator.us/auth/confirm` and
     `https://housingnavigator.us/reset-password`. Remove any localhost entry.
2. **Custom SMTP** (Resend). Resend's Supabase integration can fill this in, or
   enter it under Authentication > Emails > SMTP Settings:
   - Sender: `noreply@housingnavigator.us`, name `Housing Navigator`
   - Host `smtp.resend.com`, port `465`, user `resend`, password: a Resend API
     key with sending access only. Never commit it.

   Without this, Supabase's built-in sender delivers only to members of the
   Supabase team, at about 2 emails an hour.
3. **Authentication > Rate Limits**: check the emails-per-hour value after
   step 2. Supabase documents 30 as the starting value with custom SMTP.
4. **Authentication > Emails > Templates**: paste each file's full HTML.

   | Template | Subject | File |
   |---|---|---|
   | Confirm sign up | Confirm your email for Housing Navigator | `confirm-signup.html` |
   | Reset password | Reset your Housing Navigator password | `reset-password.html` |
   | Invite user | You're invited to Housing Navigator | `invite.html` |

In Resend, keep click tracking off for this domain: it rewrites links.

## Check it

- Sign up with an address that is **not** on the Supabase team, open the email
  on a phone, confirm, then sign in.
- Reset that account's password from a different device.
- This prints `https://housingnavigator.us...`, never localhost:
  `curl -s -o /dev/null -w '%{redirect_url}' "$VITE_SUPABASE_URL/auth/v1/verify?token=x&type=signup"`
