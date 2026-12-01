import Link from "next/link";
import { getBrand } from "@/lib/branding";

const metadataBrand = getBrand();

export const metadata = {
  title: `Privacy Policy | ${metadataBrand.issuingAgent} bookings`,
  description: `How we collect, use, and protect personal data — including passport and visa copies — when you book flights or cargo through ${metadataBrand.issuingAgent}.`,
};

function H2({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="font-[family-name:var(--font-syne)] text-xl font-semibold">
      {children}
    </h2>
  );
}

export default function PrivacyPage() {
  const brand = getBrand();
  const contact = brand.supportEmail || brand.agentEmail;

  return (
    <main className="page-shell pb-safe">
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent">
          Legal
        </p>
        <h1 className="heading-gradient mt-2 font-[family-name:var(--font-syne)] text-3xl font-semibold tracking-tight sm:text-4xl">
          Privacy Policy
        </h1>
        <p className="mt-3 text-sm text-muted">
          Last updated 1 December 2026. This policy explains how{" "}
          {brand.issuingAgent} (“we”, “us”) handles personal information when you
          book {brand.airlineName} charter flights or cargo on this site, or with
          our staff in person or by phone.
        </p>

        <div className="prose-privacy mt-10 space-y-8 text-sm leading-relaxed text-foreground">
          <section>
            <H2>What we collect</H2>
            <p className="mt-2 text-muted">
              When you request a quote or complete a booking we may collect your
              name, email address, phone number, passport number and expiry
              date, nationality,
              date of birth (for children and infants), travel dates, meal and
              assistance requests, payment and billing details (processed by
              Stripe for card payments), and messages you send us about your
              booking.
            </p>
            <p className="mt-3 text-muted">
              <strong className="text-foreground">Passport and visa copies.</strong>{" "}
              For every passenger — including children and infants — we collect
              a copy of the passport photo page and of the visa grant for the
              trip. If a passenger does not need a visa (for example a citizen or
              permanent resident of the destination country), we record the
              reason they give instead.
            </p>
            <p className="mt-3 text-muted">
              <strong className="text-foreground">Cargo declarations.</strong>{" "}
              For cargo we collect the sender’s and receiver’s contact details,
              the Bhutan Taxpayer Number (TPN) of the party in Bhutan (or why
              there is none), each item with its quantity and declared value,
              box dimensions and weight, and your signed declaration. With the
              signature we record your name, the date and time, and the IP
              address and browser it was signed from.
            </p>
          </section>

          <section>
            <H2>How we use it</H2>
            <ul className="mt-2 list-disc space-y-2 pl-5 text-muted">
              <li>To hold seats, create bookings, invoices, and e-tickets</li>
              <li>To process card payments or verify bank transfers</li>
              <li>To email invoices, confirmation, and travel documents</li>
              <li>
                To meet Australian Border Force requirements for our charter
                flights between Perth and Paro (passport and visa copies)
              </li>
              <li>
                To clear your cargo through Bhutan Customs (cargo declaration,
                TPN and signature)
              </li>
              <li>To prevent fraud and keep the booking system secure</li>
              <li>To respond to support requests about your reservation</li>
            </ul>
          </section>

          <section>
            <H2>How we protect passport and visa copies</H2>
            <ul className="mt-2 list-disc space-y-2 pl-5 text-muted">
              <li>
                Copies are uploaded over an encrypted (HTTPS) connection and kept
                in private storage that is not publicly accessible.
              </li>
              <li>
                Only our authorised ticketing staff can open them, after signing
                in to our booking system. Every time a copy is opened we record
                which staff login opened it, when, and from which IP address.
              </li>
              <li>
                We accept only photos (JPEG, PNG, WebP) and PDFs, and check each
                file before storing it.
              </li>
            </ul>
          </section>

          <section>
            <H2>Who we share it with</H2>
            <p className="mt-2 text-muted">
              We share only what is needed to fulfil your booking:{" "}
              {brand.airlineName} / operational partners for travel documents,
              Stripe for card processing, our email provider for transactional
              messages, and our hosting, database and file-storage providers.
            </p>
            <p className="mt-3 text-muted">
              Passport and visa copies may be provided to Australian Border
              Force, Bhutanese immigration authorities and {brand.airlineName}{" "}
              when they request them for your flight. Cargo declarations are
              provided to Bhutan Customs. We do not sell your personal
              information.
            </p>
          </section>

          <section>
            <H2>Retention</H2>
            <ul className="mt-2 list-disc space-y-2 pl-5 text-muted">
              <li>
                Booking and invoice records are kept for as long as required for
                aviation, tax, and dispute resolution purposes.
              </li>
              <li>
                Passport and visa copies are kept with your booking until our
                staff delete them — for example when you ask us to after you
                have travelled — or until the booking itself is deleted.
              </li>
              <li>
                If you upload copies but do not complete the booking, they are
                deleted automatically after 48 hours.
              </li>
              <li>
                Cargo declarations and signatures are kept with the cargo booking
                record.
              </li>
              <li>
                Soft-held quotes that are not completed expire automatically and
                related temporary data is removed or marked expired.
              </li>
            </ul>
          </section>

          <section>
            <H2>Your choices</H2>
            <p className="mt-2 text-muted">
              You can ask for access to, correction of, or deletion of personal
              data we hold about you — including your passport and visa copies
              once you have travelled — where applicable law allows. Contact{" "}
              <a
                href={`mailto:${contact}`}
                className="font-semibold text-accent underline"
              >
                {contact}
              </a>
              .
            </p>
          </section>

          <section>
            <H2>Cookies &amp; session</H2>
            <p className="mt-2 text-muted">
              We use a session cookie so your cart, seat holds, uploaded
              documents and checkout stay tied to your browser. It is required
              for booking and is not used for advertising.
            </p>
          </section>
        </div>

        <p className="mt-10 text-sm text-muted">
          <Link
            href="/"
            className="font-semibold text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
          >
            Back to search
          </Link>
        </p>
      </div>
    </main>
  );
}
