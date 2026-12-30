import type { BrowserContext, Locator, Page } from 'playwright';
import type { DocumentationLocale } from '../locales.js';
import { openStudioShop, studioPreviewFailure } from './targeted-outreach-capture.js';
import type { OutreachPlan } from './targeted-outreach-config.js';
import { createStudioViewportRecorder, readingHoldFrames, type StudioViewportFrame } from './targeted-outreach-viewport.js';
import { VIDEO_OUTPUT_FPS } from './video-quality.js';
import { matchesWooDemoLanguage } from './woocommerce-demo-locale-profile.js';

const studioOrigins = {
  test: 'https://commerce-test.modainteract.com',
  production: 'https://commerce.modainteract.com',
} as const;

type ConversationCopy = {
  shopperMessage: string;
  merchantReply: string;
  shopperFollowUp: string;
  scenes: OutreachPlan['scenes'];
};

const conversationCopies: Partial<Record<DocumentationLocale, ConversationCopy>> = {
  de: {
    shopperMessage: 'Voinko jatkaa ostoksiani samalla kassalinkillä?',
    merchantReply: 'Ja, öffnen Sie den Link in der Erinnerung. Dort finden Sie Ihren Warenkorb.',
    shopperFollowUp: 'Kiitos! Voinko vielä muuttaa ostoskorini sisältöä ennen maksamista?',
    scenes: [
      { title: 'Ein Chat, zwei Sprachen', text: 'Commerce Studio zeigt, wie eine echte WhatsApp-Unterhaltung abläuft. Wir testen die Erinnerung, die Antworten und die Übergabe zwischen Händler und KI. Studio zeigt, was der Kunde sehen würde, und simuliert den Versand.' },
      { title: 'Die Erinnerung erstellen', text: 'Für den Testwarenkorb wählen wir Finnland als Land des Kunden. Studio erstellt daraus die erste WhatsApp-Erinnerung.' },
      { title: 'Die Erinnerung auf Finnisch', text: 'So sieht der Kunde in Finnland die Erinnerung auf WhatsApp. Über die Schaltfläche kann er zu seinem Warenkorb zurückkehren.' },
      { title: 'Der Händler übernimmt', text: 'Der Händler übernimmt den Chat. Der Kunde fragt auf Finnisch nach seinem Checkout-Link. Studio zeigt die deutsche Übersetzung direkt unter der Nachricht.' },
      { title: 'Auf Deutsch schreiben', text: 'Der Händler schreibt seine Antwort auf Deutsch und prüft die finnische Übersetzung, bevor er sie übernimmt.' },
      { title: 'Auf Finnisch antworten', text: 'In der Kundenvorschau erscheint die finnische Antwort im selben Verlauf.' },
      { title: 'An die KI übergeben', text: 'Der Kunde stellt noch eine Frage auf Finnisch. Sobald der Händler die Unterhaltung an die KI übergibt, übernimmt sie die offene Frage.' },
      { title: 'Die KI antwortet weiter', text: 'Die KI antwortet auf Finnisch im selben Chat. Der Kunde kann die Unterhaltung direkt fortsetzen.' },
    ],
  },
};

export function hasConversationScript(locale: DocumentationLocale) {
  return Boolean(conversationCopies[locale]);
}

export function conversationRecordingPlan(plan: OutreachPlan, environment?: string) {
  const conversation = conversationCopies[plan.locale];
  if (!conversation) {
    throw new Error(`The translation and handover script for ${plan.locale} is not available yet. Use --locale de for the pilot.`);
  }
  let studio = plan.store.studio;
  if (environment !== undefined) {
    if (environment !== 'test' && environment !== 'production') {
      throw new Error('Choose --studio-environment test or --studio-environment production.');
    }
    studio = studioOrigins[environment];
  }
  return {
    ...plan,
    scenes: conversation.scenes,
    conversation,
    store: {
      ...plan.store,
      studio,
      shopId: studio === plan.store.studio ? plan.store.shopId : null,
      basket: plan.platform === 'woocommerce'
        ? [{ productId: '72', quantity: 1 }]
        : plan.store.basket,
    },
  };
}

export type ConversationRecordingPlan = ReturnType<typeof conversationRecordingPlan>;

async function translate(page: Page, section: Locator, expectedLanguage: string) {
  const translated = section.getByTestId('studio-translated-text');
  const request = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/translation'),
  );
  const [response] = await Promise.all([request, section.getByTestId('studio-translate').click()]);
  if (!response.ok()) {
    throw new Error(`Commerce Studio translation returned HTTP ${response.status()} at ${new URL(response.url()).host}.`);
  }
  await translated.waitFor({ state: 'visible' });
  const text = (await translated.innerText()).trim();
  if (!text || !matchesWooDemoLanguage(await translated.getAttribute('lang'), expectedLanguage)) {
    throw new Error(`Commerce Studio did not display the translation in ${expectedLanguage}.`);
  }
  return text;
}

export async function captureStudioConversation(
  context: BrowserContext, plan: ConversationRecordingPlan, workDirectory: string,
) {
  const page = await context.newPage();
  const record = createStudioViewportRecorder(page, workDirectory);
  const overview: StudioViewportFrame[] = [];
  const generation: StudioViewportFrame[] = [];
  const initialReminder: StudioViewportFrame[] = [];
  const shopperTranslation: StudioViewportFrame[] = [];
  const translatedDraft: StudioViewportFrame[] = [];
  const sentReply: StudioViewportFrame[] = [];
  const handover: StudioViewportFrame[] = [];
  const resumed: StudioViewportFrame[] = [];

  async function showReply(shots: StudioViewportFrame[], message: Locator) {
    await message.waitFor({ state: 'visible' });
    const parts = message.locator([
      'img', ':scope > p', '.test-conversation-captured-bubble p', '.test-conversation-checkout-link',
    ].join(', '));
    for (const part of await parts.all()) {
      const isImage = await part.evaluate((element) => element instanceof HTMLImageElement);
      if (isImage) await settleImage(part);
      const text = (await part.innerText()).trim();
      await record(shots, part, text ? readingHoldFrames(text, plan.shopperLocale) : 2 * VIDEO_OUTPUT_FPS);
    }
    if (!shots.length) throw new Error('Commerce Studio did not render a reply to record.');
  }

  try {
    await openStudioShop(page, plan, plan.locale);
    const language = await page.locator('.studio-frame').getAttribute('lang');
    if (language !== plan.locale) {
      throw new Error(`Commerce Studio at ${plan.store.studio} needs the ${plan.locale} demo navigation update before recording.`);
    }
    await record(overview);
    await page.getByTestId('studio-test-recovery').click();
    const panel = page.getByTestId('studio-outreach');
    await panel.getByTestId('studio-basket-selection').selectOption('manual');
    const basket = panel.getByTestId('studio-preview-basket');
    for (const [index, { productId, quantity }] of plan.store.basket.entries()) {
      if (index) await basket.getByTestId('studio-add-product').click();
      await basket.getByTestId('studio-product-id').nth(index).fill(productId);
      await basket.getByTestId('studio-product-quantity').nth(index).fill(String(quantity));
    }
    const country = panel.getByTestId('studio-shopper-country');
    await country.selectOption(plan.country);
    const settings = panel.getByTestId('studio-outreach-settings').locator('summary');
    await settings.click();
    await panel.getByTestId('studio-basket-timeout').fill('30000');
    const budget = panel.getByTestId('studio-preview-outputTokens');
    if (Number(await budget.inputValue()) < 2400) await budget.fill('2400');
    await settings.click();
    await record(generation, country, 4 * VIDEO_OUTPUT_FPS);
    const preview = panel.getByTestId('studio-preview-reminder');
    await record(generation, preview);
    await preview.click();
    const reminder = panel.getByTestId('studio-whatsapp-reminder');
    const refusal = panel.getByRole('alert');
    const generating = panel.locator('[data-testid="studio-outreach-status"][data-status="RUNNING"]');
    await generating.or(reminder).or(refusal).first().waitFor({ state: 'visible', timeout: 140_000 });
    if (await generating.isVisible()) await record(generation);
    await reminder.or(refusal).first().waitFor({ state: 'visible', timeout: 140_000 });
    if (!await reminder.isVisible()) throw studioPreviewFailure(await refusal.first().innerText(), plan);
    const outreachLanguage = panel.getByTestId('studio-outreach-language');
    if (await outreachLanguage.getAttribute('data-source') !== 'SHOPPER_PHONE' ||
        !matchesWooDemoLanguage(await outreachLanguage.getAttribute('data-language'), plan.shopperLocale)) {
      throw new Error(`Commerce Studio did not render a ${plan.shopperLocale} reminder for ${plan.country}.`);
    }
    const reminderImage = reminder.locator('img');
    if (await reminderImage.count()) await settleImage(reminderImage);
    const reminderText = reminder.locator(':scope > p');
    await record(initialReminder, reminderText, readingHoldFrames(await reminderText.innerText(), plan.shopperLocale));

    await panel.getByTestId('studio-continue-to-reply').click();
    const features = page.getByTestId('studio-conversation-features');
    const availableFeatures = features.locator('input[type="checkbox"]:enabled');
    const merchantKnowledge = availableFeatures.and(features.locator('[data-feature-key="merchant_knowledge"]'));
    const feature = await merchantKnowledge.count() ? merchantKnowledge : availableFeatures.first();
    await feature.check();
    await page.getByTestId('studio-open-conversation').click();
    const chat = page.getByRole('dialog');
    await chat.getByTestId('studio-start-conversation').click();
    const control = chat.getByTestId('studio-conversation-control');
    const switchControl = control.getByTestId('studio-switch-control');
    await switchControl.click();
    await chat.locator('[data-testid="studio-conversation-control"][data-mode="HUMAN"]').waitFor();
    await record(shopperTranslation, control);

    const shopperInput = chat.locator('#test-conversation-message');
    const submitShopper = chat.getByTestId('studio-submit-shopper');
    const shoppers = chat.getByTestId('studio-message-user');
    const shopperMessage = shoppers.filter({ hasText: plan.conversation.shopperMessage });
    await shopperInput.fill(plan.conversation.shopperMessage);
    await submitShopper.click();
    await record(shopperTranslation, shopperMessage.locator(':scope > p'),
      readingHoldFrames(plan.conversation.shopperMessage, plan.shopperLocale));
    const shopperTranslationPanel = shopperMessage.getByTestId('studio-shopper-translation');
    const german = await translate(page, shopperTranslationPanel, plan.locale);
    if (german === plan.conversation.shopperMessage) throw new Error('The shopper translation repeated the original message.');
    await record(shopperTranslation, shopperTranslationPanel.getByTestId('studio-translated-text'),
      readingHoldFrames(german, plan.locale));

    const draft = chat.locator('#test-conversation-merchant-reply');
    const draftTranslation = chat.getByTestId('studio-draft-translation');
    await draft.fill(plan.conversation.merchantReply);
    await record(translatedDraft, draft, readingHoldFrames(await draft.inputValue(), plan.locale));
    const finnish = await translate(page, draftTranslation, plan.shopperLocale);
    if (finnish === plan.conversation.merchantReply || await draft.inputValue() !== plan.conversation.merchantReply) {
      throw new Error('The draft translation did not preserve and translate the original merchant reply.');
    }
    await record(translatedDraft, draftTranslation.getByTestId('studio-translated-text'),
      readingHoldFrames(finnish, plan.shopperLocale));
    await draftTranslation.getByTestId('studio-use-translation').click();
    if (await draft.inputValue() !== finnish) throw new Error('Studio did not apply the translated draft.');
    await chat.getByTestId('studio-submit-merchant').click();
    const merchantReply = chat.getByTestId('studio-message-merchant').filter({ hasText: finnish });
    await showReply(sentReply, merchantReply);

    const assistantMessages = chat.getByTestId('studio-message-assistant');
    const previousAssistantCount = await assistantMessages.count();
    await shopperInput.fill(plan.conversation.shopperFollowUp);
    await submitShopper.click();
    const followUp = shoppers.filter({ hasText: plan.conversation.shopperFollowUp });
    await record(handover, followUp.locator(':scope > p'),
      readingHoldFrames(plan.conversation.shopperFollowUp, plan.shopperLocale));
    if (await assistantMessages.count() !== previousAssistantCount) {
      throw new Error('The AI replied while the merchant controlled the conversation.');
    }
    await switchControl.click();
    await chat.locator('[data-testid="studio-conversation-control"][data-mode="AI"]').waitFor();
    await record(handover, control);
    const nextReply = assistantMessages.nth(previousAssistantCount);
    await nextReply.waitFor({ timeout: 140_000 });
    if (await followUp.count() !== 1) throw new Error('Resuming AI added a duplicate shopper message.');
    await showReply(resumed, nextReply);

    return [overview, generation, initialReminder, shopperTranslation, translatedDraft, sentReply, handover, resumed];
  } finally {
    await page.close();
  }
}

async function settleImage(image: Locator) {
  await image.evaluate((element) => Promise.race([
    (element as HTMLImageElement).decode().catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 4000)),
  ]));
}
