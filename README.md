# Karobar Pharmacy

The till, batches and register for a medical store. It runs on one computer in the shop and keeps working when the internet is down.

![Selling a controlled medicine: the patient and doctor are written down before payment](docs/sell.png)

- **Expired medicine can't be sold.** Every batch has its expiry date, the one that expires first is sold first, and the till refuses the rest.
- **Search by brand or generic name**, or scan the barcode
- **Prescriptions**: a cashier can't sell a medicine that needs one. A pharmacist confirms it at the till, for each medicine.
- **Controlled register**: patient, ID card, doctor and batch, written with the sale and never editable. Prints on A4.
- **Recalls**: find everyone who may still have some of a batch, in every branch, even after it sold out
- **Expiry list**: what goes off in 90 or 180 days and what it cost, with write-offs logged
- **Everything a till needs**: cash drawer, refunds back into the batches they came from, customers on account, branches, reports, receipt printing
- **English and Urdu**, on a computer, tablet or phone

| What is going off | The controlled register |
|---|---|
| <img src="docs/expiry.png" width="420" alt="Batches that expire within 90 days, with their stock and buttons to write off, count or list buyers"> | <img src="docs/register.png" width="420" alt="The register: medicine, batch, patient, doctor and who sold it"> |

> **Early version (0.1).** Try it alongside your current system before you rely on it. It has not been checked by a drug inspector or a lawyer: ask yours whether the register meets the rules where you are. It gives no medical advice and does not check doses or how medicines act together. Not here yet: purchase orders, supplier accounts, selling part of a strip with its own price (make the tablet the unit and price it per tablet), and tax authority invoicing. The Urdu needs a native reader's review.

## Install

You need [Docker](https://docs.docker.com/get-docker/).

```sh
git clone https://github.com/ab069/karobar-pharmacy.git
cd karobar-pharmacy
cp .env.example .env        # then set DB_PASSWORD in it
docker compose up -d --build
docker compose exec app node src/create-owner.ts
```

Open <http://localhost:3000> and sign in with the staff code and PIN you just chose.

**Tablets and other computers** on the shop's network need the two settings explained in `.env`. Keep customers on a separate Wi-Fi.

**To update**, run `git pull` and then `docker compose up -d --build`. Your data stays.

**Backups** are made every hour the computer is on, one file for each day, into the `backups` folder. They are kept for 30 days. Set `BACKUP_DIR` in `.env` to a folder that Google Drive or OneDrive syncs, so a fire or a theft doesn't take them too. The number at the end of a file's name belongs to one installation. To bring a backup into a new, empty installation, use the name of your file here:

```sh
docker compose stop app backup
docker compose exec -T db dropdb -U karobar karobar
docker compose exec -T db createdb -U karobar karobar
docker compose exec -T db pg_restore -U karobar -d karobar --single-transaction < backups/karobar-2026-12-31-123456.dump
docker compose start app backup
```

## Batches

Give each delivery its batch number and expiry date when you press **Receive**. If the pack shows only a month, use the last day of it. A medicine can be sold up to the day before the date you enter.

Stock without a date, such as items from an imported spreadsheet, is sold only after every dated batch has gone. Find it under **Expiry**, **No expiry date**, and set its dates from the shelf. A controlled medicine can't be sold until its batch is entered.

After an import nobody has said which medicines need a prescription. Until a manager sorts them under **Medicines**, only a pharmacist can sell them.

When a sale came from two batches and part of it is returned, nobody can tell which batch came back. A recall then lists that buyer for both.

## Who can do what

| | Cashier | Pharmacist | Manager | Owner |
|---|:-:|:-:|:-:|:-:|
| Sell, cash drawer, customers | ✓ | ✓ | ✓ | ✓ |
| Sell medicines that need a prescription, see the register | | ✓ | ✓ | ✓ |
| Medicines, batches, write-offs, refunds, reports, activity | | | ✓ | ✓ |
| Staff, branches, settings | | | | ✓ |

## Work on it

Needs Node 24. Tests run against a real PostgreSQL that is downloaded for you, and in a real browser.

```sh
npm install
npx playwright install chromium
npm test                             # rules, access and money
npm run build && npm run test:e2e    # the screens
```

To run it by hand, set `DATABASE_URL` to a PostgreSQL 18 database, then `npm run dev:server` and `npm run dev`.

Sign-in, items, billing, customers, branches and reports live in [karobar-core](https://github.com/ab069/karobar-core), with [a guide to how apps are built on it](https://github.com/ab069/karobar-core/blob/main/docs/BUILDING.md). Security: see [SECURITY.md](SECURITY.md).

## Licence

[AGPL-3.0](LICENSE). You may use, change and sell it. If you let people use a changed version, including over a network, you must offer them its source.
