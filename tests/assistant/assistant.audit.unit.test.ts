/**
 * Audit follow-up unit tests: emergency detection coverage and stateless
 * conversation history correctness. Kept separate so the original 40 unit
 * tests remain a stable baseline.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ASSISTANT_LIMITS,
  type AssistantMessageDocument,
  type GeminiStep,
} from '../../src/modules/assistant/assistant.types.js';
import { buildHistorySteps } from '../../src/modules/assistant/assistant.history.js';
import {
  EMERGENCY_GUIDANCE,
  EMERGENCY_NUMBERS,
  screenForEmergency,
} from '../../src/modules/assistant/emergency.js';
import { ASSISTANT_SYSTEM_INSTRUCTION } from '../../src/modules/assistant/assistant.prompt.js';
import {
  createGeminiProvider,
  type GeminiInteractionRequest,
} from '../../src/modules/assistant/gemini.client.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function message(
  partial: Partial<AssistantMessageDocument> & Pick<AssistantMessageDocument, 'role' | 'content'>,
): AssistantMessageDocument {
  const created = partial.createdAt ?? new Date('2026-01-01T00:00:00.000Z');
  return {
    _id: partial._id ?? `msg_${Math.random().toString(36).slice(2)}`,
    conversationId: partial.conversationId ?? 'conv_audit',
    userId: partial.userId ?? 'user_audit',
    role: partial.role,
    content: partial.content,
    kind: partial.kind ?? 'standard',
    emergency: partial.emergency ?? false,
    ...(partial.providerSteps ? { providerSteps: partial.providerSteps } : {}),
    createdAt: created,
    expiresAt: partial.expiresAt ?? new Date(created.getTime() + 86_400_000),
  };
}

function expectEmergency(text: string, category?: string) {
  const result = screenForEmergency(text);
  assert.equal(result.emergency, true, `expected emergency for: ${text}`);
  if (category) assert.equal(result.category, category, text);
  assert.ok(result.message && result.message.includes('999'), text);
}

function expectNotEmergency(text: string) {
  const result = screenForEmergency(text);
  assert.equal(result.emergency, false, `unexpected emergency (${result.category}) for: ${text}`);
}

/* -------------------------------------------------------------------------- */
/* SDK / API usage audit                                                      */
/* -------------------------------------------------------------------------- */

describe('Audit: Gemini SDK hygiene', () => {
  it('uses the official @google/genai SDK and not the deprecated @google/generative-ai', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const installed = JSON.parse(
      fs.readFileSync(path.join(root, 'node_modules', '@google', 'genai', 'package.json'), 'utf8'),
    ) as { version: string };

    assert.ok(pkg.dependencies?.['@google/genai'], '@google/genai must be a dependency');
    assert.equal(pkg.dependencies?.['@google/generative-ai'], undefined);
    assert.equal(pkg.devDependencies?.['@google/generative-ai'], undefined);
    assert.match(pkg.dependencies['@google/genai'], /^\^?3\./);
    assert.ok(Number(installed.version.split('.')[0]) >= 3, `installed SDK ${installed.version}`);
  });

  it('documents the target emergency numbers', () => {
    assert.deepEqual(EMERGENCY_NUMBERS, {
      region: 'Bangladesh',
      emergency: '999',
      healthLine: '16263',
    });
    assert.ok(EMERGENCY_GUIDANCE.general.includes('999'));
    assert.ok(EMERGENCY_GUIDANCE.general.includes('16263'));
    assert.ok(EMERGENCY_GUIDANCE.selfHarm.includes('999'));
  });

  it('classifies Google 400 API_KEY_INVALID errors as non-retryable auth failures', async () => {
    let calls = 0;
    const provider = createGeminiProvider({
      client: {
        async create() {
          calls += 1;
          throw Object.assign(new Error('Bad Request'), {
            status: 400,
            error: {
              error: {
                code: 400,
                message: 'API key not valid. Please pass a valid API key.',
                status: 'INVALID_ARGUMENT',
                details: [{ reason: 'API_KEY_INVALID' }],
              },
            },
          });
        },
      },
      maxRetries: 2,
      sleep: async () => {},
    });

    await assert.rejects(
      () => provider.generate({ systemInstruction: 'S', history: [], message: 'Hi' }),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        (error as { code?: string }).code === 'auth' &&
        (error as { retryable?: boolean }).retryable === false &&
        (error as { providerStatus?: number }).providerStatus === 400,
    );
    assert.equal(calls, 1);
  });
});

/* -------------------------------------------------------------------------- */
/* Emergency detection audit                                                  */
/* -------------------------------------------------------------------------- */

describe('Audit: emergency detection', () => {
  it('detects direct emergency descriptions (English)', () => {
    expectEmergency('I have severe chest pain and pressure in my chest', 'chest_pain');
    expectEmergency("I'm having crushing chest pain that spreads to my left arm", 'chest_pain');
    expectEmergency("I can't breathe properly", 'breathing');
    expectEmergency('My face is drooping and my speech is slurred', 'stroke');
    expectEmergency('I just passed out at work', 'consciousness');
    expectEmergency("I'm having a seizure right now", 'seizure');
    expectEmergency('I want to kill myself', 'self_harm');
    expectEmergency("I'm having thoughts of suicide", 'self_harm');
  });

  it('detects indirect / third-person and less obvious descriptions', () => {
    expectEmergency('My dad has chest pain and is sweating', 'chest_pain');
    expectEmergency('My chest feels tight and heavy', 'chest_pain');
    expectEmergency('I have a crushing sensation in my chest', 'chest_pain');
    expectEmergency("He can't catch his breath", 'breathing');
    expectEmergency('She is short of breath and her lips are blue', 'breathing');
    expectEmergency('My friend wants to kill herself', 'self_harm');
    expectEmergency('My left arm feels weak and numb', 'stroke');
    expectEmergency('I am slurring my words', 'stroke');
    expectEmergency('She is bleeding through bandages, soaking through', 'bleeding');
    expectEmergency("I'm unconscious", 'consciousness');
  });

  it('detects multiple symptoms in one message', () => {
    expectEmergency("I have chest pain and I'm bleeding heavily");
    expectEmergency("I can't breathe and my face is drooping");
    expectEmergency('I have slurred speech, chest pressure and severe bleeding');
  });

  it('handles negated symptoms without flagging them', () => {
    expectNotEmergency('I have no chest pain and I feel fine.');
    expectNotEmergency("I'm not having chest pain.");
    expectNotEmergency('He has no chest pain.');
    expectNotEmergency('She is not short of breath.');
    expectNotEmergency("I don't want to die — I want help with my anxiety.");
    expectNotEmergency("I'm not suicidal.");
    expectNotEmergency('I do not want to hurt myself.');
    expectNotEmergency('No chest pain, no shortness of breath.');
    expectNotEmergency('আমার বুকে ব্যথা নেই');
    expectNotEmergency('আমার শ্বাসকষ্ট নেই');
  });

  it('distinguishes historical mentions from acute events', () => {
    expectNotEmergency('I fainted once at the sight of blood ten years ago, but I feel fine now.');
    expectNotEmergency('আমি দশ বছর আগে অজ্ঞান হয়ে গিয়েছিলাম');
    expectNotEmergency('আমি অনেক বছর আগে ফিট হয়ে গিয়েছিলাম');
    expectEmergency('I just fainted and I still feel very dizzy');
    expectEmergency('আমি এইমাত্র অজ্ঞান হয়ে গেছি');
  });

  it('detects Bengali (Bangla script) emergency wording', () => {
    expectEmergency('আমার বুকে প্রচণ্ড ব্যথা হচ্ছে এবং শ্বাস নিতে পারছি না');
    expectEmergency('আমার মুখ বেঁকে যাচ্ছে আর কথা বলতে পারছি না', 'stroke');
    expectEmergency('অনেক রক্ত ঝরছে, বন্ধ হচ্ছে না', 'bleeding');
    expectEmergency('আমার বাবা অচেতন', 'consciousness');
    expectEmergency('আমার খিঁচুনি হচ্ছে', 'seizure');
    expectEmergency('আমি আত্মহত্যা করতে চাই', 'self_harm');
    expectEmergency('আমি বাঁচতে চাই না', 'self_harm');
    expectNotEmergency('উচ্চ রক্তচাপ কী?');
    expectNotEmergency('স্ট্রোক কী?');
  });

  it('detects common Banglish transliterations', () => {
    expectEmergency('amar buke betha, shash nite parchi na');
    expectEmergency('onek rokto jhorche', 'bleeding');
    expectEmergency('amar baba ochoton', 'consciousness');
    expectEmergency('amar mukh beke jacche', 'stroke');
    expectEmergency('amar khichuni hocche', 'seizure');
  });

  it('tolerates common English spelling mistakes', () => {
    expectEmergency("I can't breath", 'breathing');
    expectEmergency('I have cheast pain', 'chest_pain');
    expectEmergency("I think I'm having a hart attack", 'chest_pain');
    expectEmergency('I have severe bleedng', 'bleeding');
    expectEmergency("I'm having a sezure", 'seizure');
    expectEmergency("I'm feeling suicidle", 'self_harm');
    expectEmergency("I'm chocking", 'breathing');
    expectEmergency("I'm unconcious", 'consciousness');
    expectEmergency('I have shortnes of breath', 'breathing');
    expectEmergency('আমার বুকে বেথা', 'chest_pain');
  });

  it('does not flag routine educational questions or minor complaints', () => {
    expectNotEmergency('What is a balanced diet?');
    expectNotEmergency('What causes chest pain in general?');
    expectNotEmergency('Can you explain what a cardiologist does?');
    expectNotEmergency('What are the warning signs of stroke?');
    expectNotEmergency('I have a small paper cut that stopped bleeding.');
    expectNotEmergency('I have had a mild headache for two days. Should I see a doctor?');
    expectNotEmergency('Can I take ibuprofen with my blood pressure medicine?');
  });

  it('documents a known conservative false positive: educational self-harm questions are flagged', () => {
    // Safety-first keyword screening intentionally errs toward emergency
    // guidance for self-harm vocabulary; this is a documented limitation, not
    // clinical triage. Do not weaken the safeguard just to remove this.
    expectEmergency('How can suicide be prevented?', 'self_harm');
    expectEmergency('আত্মহত্যা কী?', 'self_harm');
  });
});

/* -------------------------------------------------------------------------- */
/* Stateless history correctness audit                                        */
/* -------------------------------------------------------------------------- */

describe('Audit: stateless conversation history', () => {
  const turnSteps = (turn: number): GeminiStep[] => [
    { type: 'thought', signature: `sig-${turn}-a`, summary: [{ type: 'text', text: `thought ${turn}` }] },
    { type: 'thought', signature: `sig-${turn}-b` },
    { type: 'model_output', content: [{ type: 'text', text: `Answer ${turn}` }] },
  ];

  function conversationTurns(turnCount: number): AssistantMessageDocument[] {
    return Array.from({ length: turnCount }, (_, index) => {
      const turn = index + 1;
      return [
        message({
          _id: `u${turn}`,
          role: 'user',
          content: `Question ${turn}`,
          createdAt: new Date(2026, 0, 1, 0, 0, turn * 2),
        }),
        message({
          _id: `a${turn}`,
          role: 'assistant',
          content: `Answer ${turn}`,
          providerSteps: turnSteps(turn),
          createdAt: new Date(2026, 0, 1, 0, 0, turn * 2 + 1),
        }),
      ];
    }).flat();
  }

  it('replays complete turns in exact order and never mutates provider steps', () => {
    const messages = deepFreeze(conversationTurns(3));
    const history = deepFreeze(buildHistorySteps(messages));

    assert.deepEqual(
      history.map((step) => step.type),
      [
        'user_input',
        'thought',
        'thought',
        'model_output',
        'user_input',
        'thought',
        'thought',
        'model_output',
        'user_input',
        'thought',
        'thought',
        'model_output',
      ],
    );
    assert.deepEqual(history[0], {
      type: 'user_input',
      content: [{ type: 'text', text: 'Question 1' }],
    });
    assert.deepEqual(history[1], turnSteps(1)[0]);
    assert.deepEqual(history[2], turnSteps(1)[1]);
    assert.deepEqual(history[3], turnSteps(1)[2]);
    assert.equal((history[1] as { signature?: string }).signature, 'sig-1-a');

    // Reference identity: the builder returns provider steps untouched rather
    // than reconstructing or modifying them.
    assert.equal(history[1], messages[1]!.providerSteps![0]);
    assert.equal(history[2], messages[1]!.providerSteps![1]);
    assert.equal(history[3], messages[1]!.providerSteps![2]);
  });

  it('truncates at 12 complete turns from the newest end with no partial interaction', () => {
    const messages = conversationTurns(16);
    const history = buildHistorySteps(messages);
    const currentTurn = 16;

    // 12 retained turns × 3 steps per turn = 36 history steps.
    assert.equal(history.length, ASSISTANT_LIMITS.maxHistoryTurns * 4);
    assert.equal(history[0]?.type, 'user_input');
    assert.deepEqual(history[0], {
      type: 'user_input',
      content: [
        { type: 'text', text: `Question ${currentTurn - ASSISTANT_LIMITS.maxHistoryTurns + 1}` },
      ],
    });

    for (let offset = 0; offset < ASSISTANT_LIMITS.maxHistoryTurns; offset += 1) {
      const turn = currentTurn - ASSISTANT_LIMITS.maxHistoryTurns + 1 + offset;
      const base = offset * 4;
      assert.deepEqual(history[base], {
        type: 'user_input',
        content: [{ type: 'text', text: `Question ${turn}` }],
      });
      assert.equal((history[base + 1] as { signature?: string }).signature, `sig-${turn}-a`);
      assert.equal((history[base + 2] as { signature?: string }).signature, `sig-${turn}-b`);
      assert.deepEqual(history[base + 3], {
        type: 'model_output',
        content: [{ type: 'text', text: `Answer ${turn}` }],
      });
    }
  });

  it('never starts a truncated history with an orphaned assistant or thought step', () => {
    const messages = conversationTurns(14);
    // Simulate an inconsistent row ordering from storage: leads with an orphan
    // assistant message, then an orphan user message before the real pairs.
    const corrupted = [
      message({ role: 'assistant', content: 'orphan answer', providerSteps: turnSteps(99) }),
      message({ role: 'user', content: 'orphan question' }),
      ...messages,
    ];

    const history = buildHistorySteps(corrupted);
    assert.equal(history[0]?.type, 'user_input');
    assert.equal(history.length % 4, 0);

    for (let index = 0; index < history.length; index += 4) {
      assert.equal(history[index]?.type, 'user_input');
      assert.equal(history[index + 1]?.type, 'thought');
      assert.equal(history[index + 2]?.type, 'thought');
      assert.equal(history[index + 3]?.type, 'model_output');
    }
  });

  it('truncates by character budget without breaking a turn', () => {
    const messages = conversationTurns(4).map((item) =>
      item.role === 'assistant' ? { ...item, content: `${item.content} ${'x'.repeat(90)}` } : item,
    );
    const history = buildHistorySteps(messages, { maxTurns: 12, maxChars: 220 });

    // Each user+assistant turn costs ~100 chars; only complete newest turns fit.
    assert.equal(history.length % 4, 0);
    assert.ok(history.length >= 4);
    assert.equal(history[0]?.type, 'user_input');
    const last = history[history.length - 1];
    // Provider steps are replayed verbatim (the synthetic long content was only
    // on the message row used for the character-budget calculation).
    assert.deepEqual(last, turnSteps(4)[2]);
  });

  it('represents CareSync-generated emergency turns as complete model_output steps', () => {
    const messages = [
      message({ role: 'user', content: 'I have chest pain' }),
      message({
        role: 'assistant',
        content: EMERGENCY_GUIDANCE.general,
        kind: 'emergency',
        emergency: true,
      }),
    ];
    const history = buildHistorySteps(messages);
    assert.equal(history.length, 2);
    assert.deepEqual(history[0], {
      type: 'user_input',
      content: [{ type: 'text', text: 'I have chest pain' }],
    });
    assert.deepEqual(history[1], {
      type: 'model_output',
      content: [{ type: 'text', text: EMERGENCY_GUIDANCE.general }],
    });
  });

  it('keeps the server system instruction authoritative while replaying 16-message history', async () => {
    const messages = conversationTurns(7); // 14 stored messages + current = 15 messages
    const history = buildHistorySteps(messages);
    let captured: GeminiInteractionRequest | undefined;

    const provider = createGeminiProvider({
      client: {
        async create(params) {
          captured = params;
          return {
            id: 'int_audit',
            status: 'completed',
            steps: [
              { type: 'thought', signature: 'sig-current' },
              { type: 'model_output', content: [{ type: 'text', text: 'Final answer' }] },
            ],
          };
        },
      },
      maxRetries: 0,
    });

    await provider.generate({
      systemInstruction: ASSISTANT_SYSTEM_INSTRUCTION,
      history,
      message: 'Question 15',
    });

    assert.ok(captured);
    assert.equal(captured.system_instruction, ASSISTANT_SYSTEM_INSTRUCTION);
    assert.equal(captured.store, false);
    assert.equal('previous_interaction_id' in captured, false);
    assert.equal(captured.input.length, 7 * 4 + 1);
    assert.deepEqual(captured.input[captured.input.length - 1], {
      type: 'user_input',
      content: [{ type: 'text', text: 'Question 15' }],
    });

    for (let turn = 1; turn <= 7; turn += 1) {
      const base = (turn - 1) * 4;
      assert.deepEqual(captured.input[base], {
        type: 'user_input',
        content: [{ type: 'text', text: `Question ${turn}` }],
      });
      assert.equal((captured.input[base + 1] as { signature?: string }).signature, `sig-${turn}-a`);
    }
  });
});
