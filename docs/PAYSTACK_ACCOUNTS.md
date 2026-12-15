# Separate Paystack accounts

This local codebase uses the owner's account for scratch cards and the school's account for school fees.

## Environment settings

Fill the four blank entries in the local .env.local file with test credentials from the corresponding accounts.

| Setting | Account |
| --- | --- |
| PAYSTACK_SCRATCH_CARD_PUBLIC_KEY | Owner |
| PAYSTACK_SCRATCH_CARD_SECRET_KEY | Owner |
| PAYSTACK_SCHOOL_FEES_PUBLIC_KEY | School |
| PAYSTACK_SCHOOL_FEES_SECRET_KEY | School |

Scratch-card checkout is initialized on the server and therefore uses the secret key. Its public key is reserved for any future inline checkout. School fees use the school's public key for checkout and its secret key for verification. The school keys must both be in test mode or both in live mode.

No credentials were supplied or copied from a hosted environment. Restart the local development server after adding environment values. Secret keys belong in environment settings and must never be committed.

## Payment routing

New school-fee references start with GMF-SCHOOL-. New scratch-card references start with GMC-CARD-. Missing new credentials disable the corresponding flow. New transactions never fall back to the old shared account.

Both accounts can use /api/paystack/webhook on the deployed portal hostname after a separately authorized release. The handler selects the account from the reference, validates the raw request signature with that account's secret and verifies the payment through the same account before recording it. A signature from the other account is rejected.

The webhook URL is unchanged to support delayed delivery. No Paystack dashboard settings have been changed. Localhost cannot receive Paystack's public webhook requests directly.

## Payments started before separation

Keep PAYSTACK_SECRET_KEY set to the old owner's secret until older payments are reconciled. Old GMF- references and existing admissions still use this key. Old GMC- references use the old key when configured, otherwise the scratch-card key, which must belong to the same owner's account.

Do not put the school's key into PAYSTACK_SECRET_KEY. Do not rotate the owner's keys during this change without also updating legacy verification. Existing admissions retain their old configuration and remain closed locally.

Reload existing payment tabs at cutover so they receive the new checkout code and configuration.

## Validation before release

Use separate account test keys. Confirm that a scratch-card charge appears in the owner's dashboard and a school-fee charge appears in the school's dashboard. Check callbacks, webhook delivery, repeat notifications, receipts and outstanding balances. Exercise a pending old payment using its original account.

Automated tests use mocked gateway responses and synthetic records. They do not prove bank settlement or that a supplied pair of keys belongs to the same account.

This work is local only. No deployment, production environment update, bank-account change or live charge was made.
