/**
 * The people and the reasons shown in the landing page's screenshots.
 *
 * The landing page promises "who to meet, and why", so its pictures have to show
 * that. The generic double answers every pair with one stock sentence and the guide
 * captures include empty states, which is right for a guide and wrong for a shop
 * window. Shared by the capture (landing-shots.mjs types these intros in) and by the
 * coordinator double (which answers with these reasons), so the two cannot drift.
 *
 * All people are invented. Names stay the same in every language; what they write
 * and what the coordinator says is in the event's language.
 */
export const VIEWER = "Nina Horvath";
export const ORGANIZER = "Olga Novak";
export const EVENT_TITLE = "Harbour Meetup 2027";

/** Scores put the first two in "Strong matches" and the third in "Good matches". */
const SCORES = [0.93, 0.86, 0.7];
const NAMES = ["Elena Marsh", "Tomas Vrba", "Sofia Lind"];
export const PENDING = ["Jonas Weber", "Marta Silva"];

const COPY = {
  en: {
    location: "Bratislava",
    summary: "An evening by the water for people who build things: short intros, long conversations.",
    viewerBio: "Rust developer, builds privacy tools",
    pendingBio: "Looking forward to it!",
    people: [
      {
        bio: "Designer who makes cryptography feel ordinary",
        skills: ["interface design", "user research"],
        why: "Elena designs interfaces for people who never want to see a key. You write privacy tools and are looking for exactly that kind of partner.",
        starters: ["What do people get wrong first when you show them an encrypted app?", "Would you look at my onboarding for ten minutes?"],
      },
      {
        bio: "Makes open hardware, stuck on firmware",
        skills: ["electronics", "3D printing"],
        why: "Tomas has working prototypes and nobody to write the firmware. You write Rust for a living and said you miss hardware.",
        starters: ["Which chip are your prototypes on?"],
      },
      {
        bio: "Runs a community workshop",
        skills: ["community", "teaching"],
        why: "Sofia runs a workshop with two hundred members. Your tools need real people to try them.",
        starters: ["What would your members try first?"],
      },
    ],
  },
  sk: {
    location: "Bratislava",
    summary: "Večer pri vode pre ľudí, ktorí niečo tvoria: krátke predstavenia, dlhé rozhovory.",
    viewerBio: "Programujem v Ruste nástroje na ochranu súkromia",
    pendingBio: "Teším sa!",
    people: [
      {
        bio: "Dizajnérka, s ktorou je kryptografia obyčajná vec",
        skills: ["návrh rozhraní", "testovanie s ľuďmi"],
        why: "Elena navrhuje rozhrania pre ľudí, ktorí nechcú vidieť žiadny kľúč. Vy píšete nástroje na ochranu súkromia a presne takú parťáčku hľadáte.",
        starters: ["Na čom sa ľudia zaseknú ako prvé, keď im ukážete šifrovanú appku?", "Pozreli by ste sa mi na desať minút na prvé spustenie?"],
      },
      {
        bio: "Vyrába otvorený hardvér, zasekol sa na firmvéri",
        skills: ["elektronika", "3D tlač"],
        why: "Tomas má funkčné prototypy a nikoho, kto by napísal firmvér. Vy sa Rustom živíte a hardvér vám vraj chýba.",
        starters: ["Na akom čipe bežia vaše prototypy?"],
      },
      {
        bio: "Vedie komunitnú dielňu",
        skills: ["komunita", "vzdelávanie"],
        why: "Sofia vedie dielňu s dvesto členmi. Vaše nástroje potrebujú skutočných ľudí, ktorí ich vyskúšajú.",
        starters: ["Čo by vaši členovia vyskúšali ako prvé?"],
      },
    ],
  },
  cs: {
    location: "Praha",
    summary: "Večer u vody pro lidi, kteří něco tvoří: krátká představení, dlouhé rozhovory.",
    viewerBio: "Programuju v Rustu nástroje na ochranu soukromí",
    pendingBio: "Těším se!",
    people: [
      {
        bio: "Designérka, se kterou je kryptografie obyčejná věc",
        skills: ["návrh rozhraní", "testování s lidmi"],
        why: "Elena navrhuje rozhraní pro lidi, kteří nechtějí vidět žádný klíč. Vy píšete nástroje na ochranu soukromí a přesně takovou parťačku hledáte.",
        starters: ["Na čem se lidé zaseknou jako první, když jim ukážete šifrovanou appku?", "Podívala byste se mi na deset minut na první spuštění?"],
      },
      {
        bio: "Vyrábí otevřený hardware, zasekl se na firmwaru",
        skills: ["elektronika", "3D tisk"],
        why: "Tomas má funkční prototypy a nikoho, kdo by napsal firmware. Vy se Rustem živíte a hardware vám prý chybí.",
        starters: ["Na jakém čipu běží vaše prototypy?"],
      },
      {
        bio: "Vede komunitní dílnu",
        skills: ["komunita", "vzdělávání"],
        why: "Sofia vede dílnu s dvěma sty členy. Vaše nástroje potřebují skutečné lidi, kteří je vyzkoušejí.",
        starters: ["Co by vaši členové vyzkoušeli jako první?"],
      },
    ],
  },
  de: {
    location: "Berlin",
    summary: "Ein Abend am Wasser für Leute, die etwas bauen: kurze Vorstellungen, lange Gespräche.",
    viewerBio: "Rust-Entwicklerin, baut Werkzeuge für Privatsphäre",
    pendingBio: "Ich freue mich!",
    people: [
      {
        bio: "Designerin, bei der Kryptografie alltäglich wirkt",
        skills: ["Interface-Design", "Nutzertests"],
        why: "Elena gestaltet Oberflächen für Leute, die nie einen Schlüssel sehen wollen. Du baust Werkzeuge für Privatsphäre und suchst genau so jemanden.",
        starters: ["Woran scheitern Leute zuerst, wenn du ihnen eine verschlüsselte App zeigst?", "Schaust du dir zehn Minuten meinen Einstieg an?"],
      },
      {
        bio: "Baut offene Hardware, hängt an der Firmware",
        skills: ["Elektronik", "3D-Druck"],
        why: "Tomas hat fertige Prototypen und niemanden für die Firmware. Du lebst von Rust und vermisst laut Vorstellung die Hardware.",
        starters: ["Auf welchem Chip laufen deine Prototypen?"],
      },
      {
        bio: "Leitet eine offene Werkstatt",
        skills: ["Community", "Unterricht"],
        why: "Sofia leitet eine Werkstatt mit zweihundert Mitgliedern. Deine Werkzeuge brauchen echte Leute, die sie ausprobieren.",
        starters: ["Was würden deine Mitglieder zuerst ausprobieren?"],
      },
    ],
  },
  es: {
    location: "Madrid",
    summary: "Una tarde junto al agua para gente que crea cosas: presentaciones breves, conversaciones largas.",
    viewerBio: "Programo en Rust herramientas de privacidad",
    pendingBio: "¡Qué ganas!",
    people: [
      {
        bio: "Diseñadora que hace cotidiana la criptografía",
        skills: ["diseño de interfaces", "pruebas con usuarios"],
        why: "Elena diseña interfaces para gente que no quiere ver una clave. Tú escribes herramientas de privacidad y buscas justo a alguien así.",
        starters: ["¿En qué se atasca la gente primero cuando le enseñas una app cifrada?", "¿Mirarías diez minutos mi pantalla de inicio?"],
      },
      {
        bio: "Hace hardware abierto, atascado en el firmware",
        skills: ["electrónica", "impresión 3D"],
        why: "Tomas tiene prototipos que funcionan y nadie que escriba el firmware. Tú vives de Rust y dijiste que echas de menos el hardware.",
        starters: ["¿Con qué chip funcionan tus prototipos?"],
      },
      {
        bio: "Dirige un taller comunitario",
        skills: ["comunidad", "enseñanza"],
        why: "Sofia dirige un taller con doscientos miembros. Tus herramientas necesitan gente real que las pruebe.",
        starters: ["¿Qué probarían primero tus miembros?"],
      },
    ],
  },
};

export function landingCopy(locale) {
  const c = COPY[locale];
  if (!c) throw new Error(`no landing fixture for locale '${locale}'`);
  return { ...c, people: c.people.map((p, i) => ({ ...p, name: NAMES[i], score: SCORES[i] })) };
}

/** Event languages by the name the scoring prompt uses, e.g. "in Slovak (sk)". */
function promptLocale(system) {
  return /reasoning string and every icebreaker in [^(]+\((\w\w)\)/.exec(system)?.[1] ?? "en";
}

/** Answers for the coordinator double; undefined falls through to the stock reply. */
export function landingHandler({ schemaName, system, user }) {
  if (schemaName === "ai_profile") {
    for (const locale of Object.keys(COPY)) {
      const c = landingCopy(locale);
      const p = c.people.find((x) => user.includes(x.bio));
      if (p) return { summary: p.bio, skills: p.skills, interests: [], offers: [p.skills[0]], seeks: [] };
      if (user.includes(c.viewerBio)) {
        return { summary: c.viewerBio, skills: ["Rust"], interests: [], offers: ["Rust"], seeks: [] };
      }
    }
    return undefined;
  }
  if (schemaName === "batch_score" || schemaName === "reverse_batch_score") {
    const { people } = landingCopy(promptLocale(system));
    // Forward: the viewer is the target and each CANDIDATE block is a person.
    // Reverse: one shared person, and each TARGET block is somebody meeting them.
    const blocks = user.split(/^--- (?:CANDIDATE|TARGET) \d+ ---$/m);
    const sharedName = /^SHARED PERSON[^\n]*\nName: (.+)$/m.exec(blocks[0])?.[1];
    const shared = people.find((p) => p.name === sharedName);
    return {
      matches: blocks.slice(1).map((block, i) => {
        const p = schemaName === "batch_score" ? people.find((x) => block.includes(`Name: ${x.name}`)) : shared;
        const score = p?.score ?? 0.4;
        return {
          index: i + 1,
          ...(schemaName === "batch_score" && p ? { entry_name: p.name } : {}),
          score,
          similarity: score - 0.2,
          complementarity: score,
          reasoning_for_target: p?.why ?? people[2].why,
          icebreakers: p?.starters ?? [],
        };
      }),
    };
  }
  return undefined;
}
