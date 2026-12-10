import { Board } from "./components/Board";
import { Glyph, LockIcon } from "./components/Glyph";
import { CHAIN_NAME, EXPLORER, REPO_URL, deployment } from "./lib/chain";
import { ANTE, CODE_LENGTH, FAUCET_AMOUNT, SEED, SYMBOLS, shortAddress, shortHandle } from "./lib/game";
import { useCrackpot, type Crackpot, type RoundView } from "./lib/useCrackpot";

function timeAgo(timestamp: number): string {
  const seconds = Math.max(0, Math.floor(Date.now() / 1000) - timestamp);
  if (seconds < 90) return "just now";
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 129600) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} d ago`;
}

function Header({ game }: { game: Crackpot }) {
  const { me } = game;
  return (
    <header className="topbar">
      <a className="brand" href="#top">
        <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden>
          <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
          <circle cx="12" cy="12" r="3" fill="currentColor" />
          <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" strokeWidth="2" />
        </svg>
        Crackpot
      </a>
      <nav>
        <a href="#play">Play</a>
        <a href="#rounds">Rounds</a>
        <a href="#how">How it works</a>
      </nav>
      <div className="wallet">
        <span className="badge">{CHAIN_NAME} testnet</span>
        {me ? (
          <>
            <span className="badge chips" title="Your CHIP balance is an encrypted ERC-7984 balance">
              {me.balance !== undefined ? (
                `${me.balance.toString()} CHIP`
              ) : (
                <>
                  <LockIcon size={13} /> CHIP
                </>
              )}
            </span>
            <span className="badge address">{shortAddress(me.address)}</span>
          </>
        ) : (
          <button className="btn small" onClick={() => void game.connect()} disabled={game.activity.kind !== "idle"}>
            Connect wallet
          </button>
        )}
      </div>
    </header>
  );
}

function Safe({ round, me }: { round: RoundView | null; me: Crackpot["me"] }) {
  const maxPot = round ? SEED + ANTE * round.guessCount : SEED;
  return (
    <aside className="safe">
      <div className="safe-head">
        <span className="eyebrow">Round {round ? round.id : "…"}</span>
        <span className="muted">{round ? `opened ${timeAgo(round.openedAt)}` : "loading"}</span>
      </div>
      <div className="dial" aria-label="The sealed code">
        {Array.from({ length: CODE_LENGTH }, (_, i) => (
          <div key={i} className="tile sealed big" title={round ? `Ciphertext handle ${round.codeHandles[i]}` : ""}>
            <LockIcon size={20} />
            <span className="cipher">{round ? shortHandle(round.codeHandles[i]) : "······ ······"}</span>
          </div>
        ))}
      </div>
      <p className="safe-caption">
        The code was drawn on-chain by the FHE random generator. It exists only as ciphertext until someone cracks it.
      </p>
      <dl className="facts">
        <div>
          <dt>Pot</dt>
          <dd title="The pot is an encrypted balance: the seed plus every ante that was actually paid.">
            up to {maxPot} <small>CHIP</small>
          </dd>
        </div>
        <div>
          <dt>Guesses</dt>
          <dd>{round ? round.guessCount : "…"}</dd>
        </div>
        <div>
          <dt>Players</dt>
          <dd>{round ? round.players.length : "…"}</dd>
        </div>
      </dl>
      {round && round.players.length > 0 && (
        <ul className="players">
          {round.players.map((player) => (
            <li key={player.address}>
              <span>
                {shortAddress(player.address)}
                {me && player.address.toLowerCase() === me.address.toLowerCase() && <em> you</em>}
              </span>
              <span className="muted">
                {player.guesses} {player.guesses === 1 ? "guess" : "guesses"} · contents hidden
              </span>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

function Onboarding({ game }: { game: Crackpot }) {
  const { me, activity } = game;
  const busy = activity.kind !== "idle";
  const canClaim = Boolean(me?.chainOk) && game.now >= (me?.nextClaimAt ?? 0);
  const hasClaimed = Boolean(me && me.nextClaimAt > 0);
  const steps = [
    {
      title: "Connect a wallet on Sepolia",
      body: "Any browser wallet works. You need a little Sepolia ETH for gas.",
      done: Boolean(me?.chainOk),
      action: !me ? (
        <button className="btn primary" disabled={busy} onClick={() => void game.connect()}>
          Connect wallet
        </button>
      ) : !me.chainOk ? (
        <button className="btn primary" disabled={busy} onClick={() => void game.connect()}>
          Switch to Sepolia
        </button>
      ) : null,
    },
    {
      title: `Take ${FAUCET_AMOUNT} free chips`,
      body: "CHIP is a confidential ERC-7984 token with no value. Your balance is encrypted from the first mint.",
      done: hasClaimed,
      action:
        me?.chainOk && !hasClaimed ? (
          <button className="btn primary" disabled={busy || !canClaim} onClick={() => void game.claimChips()}>
            Claim chips
          </button>
        ) : null,
    },
    {
      title: "Let the game collect your antes",
      body: `One approval. Each guess then moves ${ANTE} chips into the pot as a confidential transfer.`,
      done: Boolean(me?.operator),
      action:
        me?.chainOk && hasClaimed && !me.operator ? (
          <button className="btn primary" disabled={busy} onClick={() => void game.approve()}>
            Approve
          </button>
        ) : null,
    },
  ];
  const current = steps.findIndex((step) => !step.done);
  return (
    <div className="onboarding">
      <h3>Three steps to your first guess</h3>
      <ol>
        {steps.map((step, i) => (
          <li key={step.title} className={step.done ? "done" : i === current ? "current" : ""}>
            <span className="step-number">{step.done ? "✓" : i + 1}</span>
            <div>
              <strong>{step.title}</strong>
              <p>{step.body}</p>
              {i === current && step.action}
              {i === current && busy && "step" in activity && <p className="progress">{activity.step}…</p>}
            </div>
          </li>
        ))}
      </ol>
      {!game.hasWallet && (
        <p className="fineprint">
          No wallet detected. Install <a href="https://metamask.io/download/">MetaMask</a>, then reload this page.
        </p>
      )}
    </div>
  );
}

function Rounds({ game }: { game: Crackpot }) {
  const { history, me, audits } = game;
  const busy = game.activity.kind !== "idle";
  return (
    <section id="rounds" className="section">
      <div className="section-head">
        <h2>Settled rounds</h2>
        <p>
          When a round is won its code becomes publicly decryptable. Anyone can check it, and every player can re-check
          the clues they were given.
        </p>
      </div>
      {history.length === 0 ? (
        <p className="empty">No round has been cracked yet. The first pot is waiting.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Round</th>
                <th>Code</th>
                <th>Winner</th>
                <th>Guesses</th>
                <th>Settled</th>
                <th>Verify</th>
              </tr>
            </thead>
            <tbody>
              {history.map((past) => {
                const played = me && past.players.some((p) => p.address.toLowerCase() === me.address.toLowerCase());
                const result = audits[past.id];
                return (
                  <tr key={past.id}>
                    <td className="mono">#{past.id}</td>
                    <td>
                      {past.code ? (
                        <span className="code-inline">
                          {past.code.map((symbol, i) => (
                            <Glyph key={i} symbol={symbol} size={20} />
                          ))}
                        </span>
                      ) : (
                        <span className="muted">{me ? "decrypting…" : "connect to decrypt"}</span>
                      )}
                    </td>
                    <td className="mono">
                      {past.winner ? (
                        <a href={`${EXPLORER}/address/${past.winner}`} target="_blank" rel="noreferrer">
                          {shortAddress(past.winner)}
                        </a>
                      ) : (
                        "–"
                      )}
                    </td>
                    <td>
                      {past.winnerGuesses} <span className="muted">of {past.guessCount}</span>
                    </td>
                    <td className="muted">{timeAgo(past.settledAt)}</td>
                    <td className="actions">
                      {past.codePublished ? (
                        <span className="ok">Code verified on-chain</span>
                      ) : (
                        me && (
                          <button
                            className="btn small ghost"
                            disabled={busy}
                            onClick={() => void game.publishCode(past)}
                          >
                            Publish on-chain
                          </button>
                        )
                      )}
                      {played &&
                        (result ? (
                          <span className={result.ok ? "ok" : "warn"}>
                            {result.ok ? `Your ${result.checked} clues check out` : "A clue does not match"}
                          </span>
                        ) : (
                          <button className="btn small ghost" disabled={busy} onClick={() => void game.audit(past)}>
                            Audit my clues
                          </button>
                        ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function HowItWorks() {
  const items = [
    {
      title: "A code nobody knows",
      body: "Each round the contract calls the FHEVM random generator four times. The result is four encrypted symbols. There is no seed to leak and no dealer to trust: the code has never existed in the clear anywhere.",
    },
    {
      title: "Guesses sealed in your browser",
      body: "Your four symbols are encrypted before they leave the page. The contract compares ciphertext with ciphertext and writes back an encrypted clue that only your wallet may decrypt.",
    },
    {
      title: "A race you cannot spy on",
      body: "Everyone sees how many guesses you made, never what they were or how close you got. On a transparent chain the second player would simply copy the first player's clues.",
    },
    {
      title: "A win the chain can check",
      body: "A perfect guess sets an encrypted flag. Claiming makes that one flag public, the contract verifies the decryption signatures, pays the pot in confidential chips and reveals the code for audit.",
    },
  ];
  return (
    <section id="how" className="section">
      <div className="section-head">
        <h2>How it works</h2>
        <p>Why this game needs encryption on-chain, and what you can verify afterwards.</p>
      </div>
      <div className="how-grid">
        {items.map((item, i) => (
          <article key={item.title}>
            <span className="how-number">{String(i + 1).padStart(2, "0")}</span>
            <h3>{item.title}</h3>
            <p>{item.body}</p>
          </article>
        ))}
      </div>
      <div className="visibility">
        <div>
          <h4>Public</h4>
          <ul>
            <li>Who played each round and how many guesses they made</li>
            <li>Who won, and the code once the round is settled</li>
            <li>
              The rules: {SYMBOLS.length} symbols, {CODE_LENGTH} slots, {ANTE} chips per guess
            </li>
          </ul>
        </div>
        <div>
          <h4>Encrypted</h4>
          <ul>
            <li>The code while the round is open</li>
            <li>Every guess and every clue (readable by its player only)</li>
            <li>Chip balances, antes and the pot</li>
          </ul>
        </div>
      </div>
    </section>
  );
}

export default function App() {
  const game = useCrackpot();
  const { me, round } = game;
  const playing = Boolean(me?.chainOk && me.operator);

  return (
    <div id="top" className="page">
      <Header game={game} />

      <main>
        <section className="hero">
          <h1>Crack the code. Take the pot.</h1>
          <p>
            A code-breaking race where the secret lives on-chain and nobody can read it. Your guesses and clues are
            encrypted too, so the only way to win is to out-think the other players.
          </p>
        </section>

        {game.notice && (
          <div className="banner notice" role="status">
            <span>{game.notice}</span>
            <button className="link" onClick={game.dismissNotice}>
              Dismiss
            </button>
          </div>
        )}
        {game.error && (
          <div className="banner error" role="alert">
            <span>{game.error}</span>
            <button className="link" onClick={game.dismissError}>
              Dismiss
            </button>
          </div>
        )}

        {!game.ready ? (
          <div className="banner notice">The Sepolia deployment is not configured in this build yet.</div>
        ) : (
          <section id="play" className="play">
            <Safe round={round} me={me} />
            <div className="panel">
              {playing ? <Board key={round?.id ?? 0} game={game} /> : <Onboarding game={game} />}
            </div>
          </section>
        )}

        {game.ready && <Rounds game={game} />}
        <HowItWorks />
      </main>

      <footer>
        <p className="disclaimer">This project is not audited, endorsed or operated by Zama. Use at your own risk.</p>
        <p>
          Runs on the Sepolia testnet with play-money chips that have no value.{" "}
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            Source code
          </a>
          {deployment && (
            <>
              {" · "}
              <a href={`${EXPLORER}/address/${deployment.crackpot}`} target="_blank" rel="noreferrer">
                Game contract
              </a>
              {" · "}
              <a href={`${EXPLORER}/address/${deployment.chips}`} target="_blank" rel="noreferrer">
                CHIP token
              </a>
            </>
          )}
        </p>
      </footer>
    </div>
  );
}
