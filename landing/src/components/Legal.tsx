import type { ReactNode } from "react";

/* Texts mirror dapp/src/pages/Legal.tsx — keep the two in sync. */

function LegalShell({
  title,
  updated,
  children,
}: {
  title: string;
  updated: string;
  children: ReactNode;
}) {
  return (
    <section className="relative mx-auto max-w-3xl px-6 py-24">
      <a
        href="#/"
        className="text-base text-neutral-400 transition-colors hover:text-white"
      >
        &larr; Back
      </a>
      <h1 className="mt-6 text-3xl font-bold md:text-4xl">{title}</h1>
      <p className="mt-2 text-base text-neutral-400">Last updated {updated}</p>
      <div className="panel mt-10 space-y-8 p-8 text-lg leading-relaxed text-neutral-400 md:p-10">
        {children}
      </div>
    </section>
  );
}

function Section({
  heading,
  children,
}: {
  heading: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h2 className="mb-2 text-xl font-bold text-white">{heading}</h2>
      {children}
    </section>
  );
}

export function Privacy() {
  return (
    <LegalShell title="Privacy Policy" updated="December 2026">
      <Section heading="Overview">
        <p>
          This interface gives access to an open-source parametric flight-delay
          insurance protocol on the Stellar network. It is independent software,
          not affiliated with, sponsored, or endorsed by the Stellar Development
          Foundation, and it is early-stage software that may contain bugs.
        </p>
        <p className="mt-2">
          This page describes what the people who operate this interface process
          when you use the application. The interface is run by the
          project&rsquo;s contributors; there is no company behind it at this
          time.
        </p>
      </Section>
      <Section heading="What we collect">
        <p>
          We do not use analytics, advertising trackers, or cookies, and we do
          not ask for your name, email address, or phone number. Using the
          application does involve the following:
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-6">
          <li>
            <strong>Network address.</strong>{" "}
            Our hosting provider receives your IP address with every request, as
            any website does. We keep a record of it for up to one hour to limit
            how often one caller can use our servers, and then delete it.
          </li>
          <li>
            <strong>Approximate location.</strong>{" "}
            Our hosting provider estimates your country and region from your IP
            address. We use that estimate at the moment of the request to refuse
            service in places where it is not offered. We do not store it.
          </li>
          <li>
            <strong>Wallet address and activity.</strong>{" "}
            Your Stellar public address is used to build the transactions you
            sign. Purchases and settlements are public on the ledger. We also
            keep a copy of them, including the buyer&rsquo;s address, in our own
            database, to run the service and to show policies and results. That
            copy is kept for as long as the service runs.
          </li>
          <li>
            <strong>Public leaderboard.</strong>{" "}
            Wallet addresses and their results (premiums paid and payouts
            received) are shown on a public leaderboard in the application. This
            is the same information anyone can read from the ledger.
          </li>
          <li>
            <strong>In your browser.</strong>{" "}
            Display preferences, your acceptance of the first-visit notice, and
            a record of which alerts you have already seen are stored locally in
            your browser. They are not sent to us, and clearing the site data in
            your browser removes them.
          </li>
        </ul>
      </Section>
      <Section heading="Blockchain data">
        <p>
          All Stellar transactions are public and permanent: policy purchases,
          vault deposits and withdrawals, and settlements. On-chain data cannot
          be deleted or changed by us or by anyone else. The copy in our own
          database is separate from the ledger; to ask about it, use the contact
          route below.
        </p>
      </Section>
      <Section heading="Who else is involved">
        <ul className="mt-2 list-disc space-y-1 pl-6">
          <li>
            <strong>Hosting (Vercel).</strong>{" "}
            Serves this interface and runs our server code. It receives your IP
            address and provides the location estimate described above.
          </li>
          <li>
            <strong>Database (Supabase).</strong>{" "}
            Stores the records described above.
          </li>
          <li>
            <strong>Stellar network access.</strong>{" "}
            Your browser talks directly to public Stellar RPC and Horizon
            endpoints to read the ledger and submit transactions. Their
            operators see your IP address and the addresses you look up.
          </li>
          <li>
            <strong>Your wallet.</strong>{" "}
            Wallet connections and signing are handled by your wallet provider,
            under its own terms.
          </li>
          <li>
            <strong>Flight and weather data (FlightAware, Open-Meteo).</strong>{" "}
            Our servers send these providers flight numbers, dates, and airport
            locations. They receive nothing about you.
          </li>
        </ul>
        <p className="mt-2">
          We do not sell personal data or share it for advertising. We do not
          control the third parties above; their own policies apply to what they
          receive.
        </p>
      </Section>
      <Section heading="Changes">
        <p>
          We will update this page when what we process changes.
        </p>
      </Section>
      <Section heading="Contact">
        <p>
          Questions or issues? Open one on{" "}
          <a
            href="https://github.com/SentinelFi"
            target="_blank"
            rel="noopener noreferrer"
            className="text-highlight transition-colors hover:text-white"
          >
            GitHub
          </a>
          .
        </p>
      </Section>
    </LegalShell>
  );
}

export function Terms() {
  return (
    <LegalShell title="Terms of Service" updated="December 2026">
      <Section heading="Acceptance">
        <p>
          By using this interface you agree to these terms. If you do not
          agree, do not use it. This is experimental, early-stage software
          provided on an "as is" basis with no warranties of any kind.
        </p>
      </Section>
      <Section heading="Not financial advice">
        <p>
          Nothing here is financial, legal, or tax advice. Parametric insurance
          and underwriting carry risk, including the total loss of funds you
          commit. You are solely responsible for your decisions.
        </p>
      </Section>
      <Section heading="How the protocol works">
        <ul className="mt-2 list-disc space-y-1 pl-6">
          <li>
            Buying cover stakes a fixed premium on a flight being delayed past
            its threshold; a payout is made if an oracle records that outcome.
          </li>
          <li>
            Underwriting deposits capital into a shared pool that earns
            premiums and absorbs payouts.
          </li>
          <li>
            Settlement is automated and depends on third-party flight data and
            on-chain oracles, which may be delayed or wrong.
          </li>
          <li>
            If a flight&rsquo;s outcome cannot be established from that data
            within 14 days of the flight, the cover settles as on-time: no
            payout is made and the premium is not returned.
          </li>
        </ul>
      </Section>
      <Section heading="Smart-contract risk">
        <p>
          Smart contracts may contain bugs or vulnerabilities. Transactions are
          irreversible. You interact with the contracts at your own risk and
          should do your own research.
        </p>
      </Section>
      <Section heading="Limitation of liability">
        <p>
          To the maximum extent permitted by law, the contributors are not
          liable for any loss or damage arising from your use of the protocol
          or this interface.
        </p>
      </Section>
    </LegalShell>
  );
}

export function Disclaimers() {
  return (
    <LegalShell title="Disclaimers" updated="December 2026">
      <Section heading="Scope">
        <p>
          These disclaimers cover this website, the documentation, and any
          other material published around this protocol. Reading, browsing, or
          transacting through this interface means you accept them.
        </p>
      </Section>
      <Section heading="Nothing here is advice">
        <p>
          Everything on this site is general information. None of it is &mdash;
          or should be read as &mdash; investment, financial, legal, tax,
          accounting, or insurance advice, and nothing here recommends that you
          buy cover, deposit into the vault, or hold any digital asset. Talk to
          a qualified professional before making decisions that depend on your
          personal situation.
        </p>
      </Section>
      <Section heading="Open-source contracts, run by operators">
        <p>
          This protocol is a set of open-source smart contracts deployed on the
          Stellar network. Your funds are held by those contracts, not by any
          person, and you sign every transaction yourself. The contributors are
          not your broker, agent, or insurer of record. Payouts are funded by
          the underwriting vault, not by the contributors.
        </p>
        <p className="mt-2">
          The protocol is not autonomous, and you should know what its operators
          can do:
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-6">
          <li>
            A single owner key can pause any of the contracts and can upgrade
            their code. A pause stops purchases, settlement, deposits, and
            withdrawals until it is lifted; payouts that have already been
            settled stay claimable. An upgrade can change any of the
            contracts&rsquo; rules, including the ones described on this site.
          </li>
          <li>
            The operators run the only oracle. The same party that sets the
            price of cover also reports the flight outcomes that decide payouts.
          </li>
          <li>
            The operators run the automated jobs that settle flights and process
            underwriting deposits and withdrawals, and can pause or reprice
            individual routes. If those jobs stop, settlement and withdrawals
            wait until they resume.
          </li>
          <li>
            This website is one way of reaching the contracts and can refuse
            service. The contracts can also be called directly.
          </li>
        </ul>
        <p className="mt-2">
          Under the code as deployed, nobody can move funds out of your wallet,
          and a confirmed transaction or a settled outcome cannot be reversed.
        </p>
      </Section>
      <Section heading="No guarantee fund or backstop">
        <p>
          Payouts are funded only
          by capital locked in the underwriting vault and depend on the oracle
          reporting the outcome. Nobody else stands behind them.
        </p>
      </Section>
      <Section heading="No affiliation">
        <p>
          Independent, not affiliated with the Stellar Development Foundation.
          This project builds on the Stellar network and its open-source
          tooling, but it is not sponsored, endorsed, or operated by the
          Stellar Development Foundation; "Stellar" and "Soroban" are
          referenced only to describe where the protocol runs.
        </p>
      </Section>
      <Section heading="You keep custody">
        <p>
          You interact through your own wallet and remain solely responsible
          for your keys, your credentials, and everything signed with them.
          There is no password reset on a blockchain: lost keys mean lost
          access, and nobody can recover them or undo a confirmed transaction.
        </p>
      </Section>
      <Section heading="Risk of loss">
        <p>
          Using DeFi protocols involves substantial risk. Smart contracts can
          contain defects even after review; oracles and the flight data behind
          them can be late, incomplete, or wrong; stablecoins can trade away
          from their peg; and network congestion or outages can delay
          settlement. Premiums you stake and capital you underwrite with can be
          lost entirely. Commit only what you can afford to lose.
        </p>
      </Section>
      <Section heading="Independent third parties">
        <p>
          Wallets, RPC endpoints, block explorers, bridges, aviation data
          providers, and other services reachable from this interface are built
          and operated by independent parties. Links to them are provided for
          convenience: the contributors have not audited them and do not
          endorse or guarantee their security, availability, or accuracy.
        </p>
      </Section>
      <Section heading="Estimates and forward-looking figures">
        <p>
          Some numbers shown in this interface &mdash; delay-risk estimates,
          trend sparklines, projected yields &mdash; are labelled as estimates
          or illustrative series. They are not measured history and not a
          promise of future performance; any forward-looking figure is
          inherently uncertain and can turn out to be wrong.
        </p>
      </Section>
      <Section heading="Regulatory status">
        <p>
          The legal treatment of digital assets and parametric protection
          products differs between jurisdictions and continues to change.
          Nothing published here is an offer or solicitation in any place where
          such an offer would be unlawful, and the protocol is not presented as
          a licensed or regulated financial or insurance service. It is your
          responsibility to confirm that using it is lawful where you live and
          to handle any consequences.
        </p>
      </Section>
      <Section heading="No warranties, no liability">
        <p>
          The interface, the contracts, and all related materials are provided
          "as is" and "as available", without warranties of any kind, express
          or implied. To the maximum extent the law allows, the contributors
          accept no liability for any loss or damage &mdash; direct or
          indirect, including lost assets or lost profits &mdash; arising from
          your use of, or inability to use, the protocol or this interface.
        </p>
      </Section>
    </LegalShell>
  );
}
