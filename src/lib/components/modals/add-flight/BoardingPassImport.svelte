<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { SuperForm } from 'sveltekit-superforms';

  import { browser } from '$app/env';
  import { decodeBcbp, type BcbpLeg, type BcbpPass } from '#lib/bcbp/decode.ts';
  import {
    mapBcbpLegToFormFields,
    resolveBcbpFormFields,
  } from '#lib/bcbp/form-fields.ts';
  import { Button } from '#lib/components/ui/button/index.ts';
  import { Input } from '#lib/components/ui/input/index.ts';
  import { Label } from '#lib/components/ui/label/index.ts';
  import { getAirlineByIata } from '#lib/utils/data/airlines.ts';
  import { getAirportByIata } from '#lib/utils/data/airports/cache.ts';
  import { cn } from '#lib/utils/index.ts';
  import type { FlightFormData } from '#lib/zod/flight.ts';

  let {
    form,
    open,
  }: {
    form: SuperForm<FlightFormData>;
    open: boolean;
  } = $props();

  const { form: formData } = form;
  const uid = $props.id();
  const pasteId = `${uid}-boarding-pass`;
  const legId = `${uid}-boarding-pass-leg`;

  let rawText = $state('');
  let pass = $state<BcbpPass | null>(null);
  let legIndex = $state(0);
  let busy = $state(false);
  let cameraOpen = $state(false);
  let openingCamera = $state(false);
  let status = $state('');
  let statusTone = $state<'error' | 'warning' | 'success'>('success');
  let fileInput = $state<HTMLInputElement | null>(null);

  let stream: MediaStream | null = null;
  let cameraNode: HTMLVideoElement | null = null;
  let scanGeneration = 0;
  let applyGeneration = 0;

  const setStatus = (
    message: string,
    tone: 'error' | 'warning' | 'success',
  ) => {
    status = message;
    statusTone = tone;
  };

  // Padding inside the barcode is significant. Drop line breaks only.
  const barcodeText = (value: string) =>
    value
      .replace(/^\uFEFF/, '')
      .replace(/[\r\n\t]/g, '')
      .trimStart();

  const emptyToNull = (value: string) => (value === '' ? null : value);

  const legFlightNumber = (current: BcbpPass, leg: BcbpLeg, index: number) => {
    const mapped = mapBcbpLegToFormFields(current, index, new Date());
    return mapped?.flightNumber || leg.flightNumberRaw.trim();
  };

  const legLabel = (current: BcbpPass, leg: BcbpLeg, index: number) => {
    const flightNumber = legFlightNumber(current, leg, index);
    const flight = [leg.operatingCarrier, flightNumber]
      .filter((part) => part.length > 0)
      .join(' ');
    const route = `${leg.from || '?'} → ${leg.to || '?'}`;
    return flight ? `${route} ${flight}` : route;
  };

  const applyLeg = async (current: BcbpPass, index: number) => {
    const generation = ++applyGeneration;
    const fields = mapBcbpLegToFormFields(current, index, new Date());
    if (generation !== applyGeneration) return false;
    if (!fields) {
      setStatus('Could not use that boarding pass leg.', 'error');
      return false;
    }

    try {
      const resolved = await resolveBcbpFormFields(fields, {
        getAirportByIata,
        getAirlineByIata,
      });
      if (generation !== applyGeneration) return false;

      formData.update((formValue) => ({
        ...formValue,
        ...(resolved.from ? { from: resolved.from } : {}),
        ...(resolved.to ? { to: resolved.to } : {}),
        ...(resolved.airline ? { airline: resolved.airline } : {}),
        flightNumber: emptyToNull(fields.flightNumber),
        datePrecision: 'day',
        departure: `${fields.departureDate}T00:00:00.000Z`,
        passengers: formValue.passengers.map((passenger, passengerIndex) =>
          passengerIndex === 0
            ? {
                ...passenger,
                seatNumber: emptyToNull(fields.seatNumber),
                seatClass: fields.seatClass,
              }
            : passenger,
        ),
      }));

      const notes: string[] = [];
      if (!resolved.from) {
        notes.push(
          fields.fromIata
            ? `Airport ${fields.fromIata} was not found.`
            : 'Departure airport was not found.',
        );
      }
      if (!resolved.to) {
        notes.push(
          fields.toIata
            ? `Airport ${fields.toIata} was not found.`
            : 'Arrival airport was not found.',
        );
      }
      if (!resolved.airline) {
        notes.push(
          fields.airlineIata
            ? `Airline ${fields.airlineIata} was not found.`
            : 'Airline was not found.',
        );
      }
      setStatus(
        notes.length > 0 ? notes.join(' ') : 'Boarding pass imported.',
        notes.length > 0 ? 'warning' : 'success',
      );
      return true;
    } catch {
      if (generation !== applyGeneration) return false;
      setStatus('Could not look up that boarding pass.', 'error');
      return false;
    }
  };

  const useBarcode = async (text: string) => {
    const decoded = decodeBcbp(barcodeText(text));
    if (!decoded.ok) return decoded.error;
    if (decoded.value.legs.length === 0) {
      return 'That boarding pass has no flights.';
    }
    pass = decoded.value;
    legIndex = 0;
    await applyLeg(decoded.value, 0);
    return null;
  };

  const importPasted = async () => {
    if (!rawText.trim()) {
      setStatus('Paste a boarding pass first.', 'error');
      return;
    }
    busy = true;
    try {
      const error = await useBarcode(rawText);
      if (error) setStatus(error, 'error');
    } finally {
      busy = false;
    }
  };

  const readLocalBarcode = async (input: Blob | ImageData) => {
    if (!browser) return [];
    const { readBarcodeTexts } = await import('./scan-barcode.ts');
    return readBarcodeTexts(input);
  };

  const importBarcode = async (
    input: Blob | ImageData,
    emptyMessage: string,
  ) => {
    busy = true;
    try {
      const texts = await readLocalBarcode(input);
      if (texts.length === 0) {
        setStatus(emptyMessage, 'error');
        return;
      }
      let message = 'Could not read that boarding pass.';
      for (const text of texts) {
        const error = await useBarcode(text);
        if (!error) return;
        message = error;
      }
      setStatus(message, 'error');
    } catch {
      setStatus('Could not read a barcode from that image.', 'error');
    } finally {
      busy = false;
    }
  };

  const onFile = (event: Event) => {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    void importBarcode(file, 'No barcode found in that image.');
  };

  const stopCamera = () => {
    scanGeneration += 1;
    const current = stream;
    stream = null;
    cameraOpen = false;
    current?.getTracks().forEach((track) => track.stop());
  };

  const bindCamera = (node: HTMLVideoElement) => {
    cameraNode = node;
    node.srcObject = stream;
    void node.play().catch(() => {});
    return {
      destroy() {
        if (cameraNode === node) cameraNode = null;
        node.srcObject = null;
      },
    };
  };

  const captureFrame = (
    node: HTMLVideoElement,
    canvas: HTMLCanvasElement,
  ): ImageData | null => {
    const sourceWidth = node.videoWidth;
    const sourceHeight = node.videoHeight;
    if (!sourceWidth || !sourceHeight) return null;
    const longest = Math.max(sourceWidth, sourceHeight);
    const scale = longest > 1600 ? 1600 / longest : 1;
    const width = Math.round(sourceWidth * scale);
    const height = Math.round(sourceHeight * scale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(node, 0, 0, width, height);
    return context.getImageData(0, 0, width, height);
  };

  const cameraMessage = (error: unknown) => {
    if (
      error instanceof DOMException &&
      (error.name === 'NotAllowedError' ||
        error.name === 'PermissionDeniedError' ||
        error.name === 'SecurityError')
    ) {
      return 'Camera access was denied.';
    }
    return 'Could not open the camera.';
  };

  const importBarcodeTexts = async (texts: string[]) => {
    let message = 'No boarding pass barcode found.';
    for (const text of texts) {
      const error = await useBarcode(text);
      if (!error) return;
      message = error;
    }
    setStatus(message, 'error');
  };

  const watchCamera = async (token: number) => {
    const canvas = document.createElement('canvas');
    while (token === scanGeneration && stream) {
      const frame = cameraNode ? captureFrame(cameraNode, canvas) : null;
      if (frame) {
        try {
          const texts = await readLocalBarcode(frame);
          if (token !== scanGeneration) return;
          if (texts.length > 0) {
            stopCamera();
            await importBarcodeTexts(texts);
            return;
          }
        } catch {
          if (token !== scanGeneration) return;
          stopCamera();
          setStatus('Could not scan that camera frame.', 'error');
          return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  };

  const startCamera = async () => {
    if (openingCamera || stream) return;
    openingCamera = true;
    stopCamera();
    const token = scanGeneration;
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' } },
      });
      if (token !== scanGeneration) {
        next.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = next;
      cameraOpen = true;
      void watchCamera(token);
    } catch (error) {
      if (token !== scanGeneration) return;
      setStatus(cameraMessage(error), 'error');
    } finally {
      openingCamera = false;
    }
  };

  const onLegChange = (event: Event) => {
    const select = event.currentTarget;
    if (!(select instanceof HTMLSelectElement) || !pass) return;
    const next = Number(select.value);
    if (!Number.isInteger(next) || next === legIndex) return;
    const previous = legIndex;
    legIndex = next;
    void applyLeg(pass, next).then((applied) => {
      if (!applied && legIndex === next) legIndex = previous;
    });
  };

  $effect(() => {
    if (open) return;
    stopCamera();
    pass = null;
    legIndex = 0;
    rawText = '';
    status = '';
  });

  onDestroy(stopCamera);
</script>

<div class="px-6 pt-4" data-testid="boarding-pass-import">
  <div class="flex flex-col gap-3">
    <div class="flex flex-col gap-1.5">
      <Label for={pasteId}>Boarding pass</Label>
      <div class="flex items-center gap-2">
        <Input
          id={pasteId}
          bind:value={rawText}
          placeholder="Paste a boarding pass barcode"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          disabled={busy}
          onkeydown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            void importPasted();
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onclick={() => void importPasted()}
        >
          Import
        </Button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onclick={() => fileInput?.click()}
      >
        Scan image
      </Button>
      <input
        bind:this={fileInput}
        type="file"
        accept="image/*"
        class="sr-only"
        aria-label="Scan boarding pass image"
        onchange={onFile}
      />
      {#if cameraOpen}
        <Button type="button" variant="outline" size="sm" onclick={stopCamera}>
          Stop camera
        </Button>
      {:else}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || openingCamera}
          onclick={() => void startCamera()}
        >
          Scan camera
        </Button>
      {/if}
    </div>

    {#if cameraOpen}
      <video
        use:bindCamera
        class="max-h-48 w-full rounded-md border bg-black object-contain"
        autoplay
        muted
        playsinline
        aria-label="Camera preview"
      ></video>
    {/if}

    {#if pass && pass.legs.length > 1}
      <div class="flex flex-col gap-1.5">
        <Label for={legId}>Leg</Label>
        <select
          id={legId}
          class={cn(
            'border-input bg-background dark:bg-input/30 flex h-9 w-full rounded-md border px-3 text-sm outline-none',
            'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
          )}
          value={String(legIndex)}
          onchange={onLegChange}
        >
          {#each pass.legs as leg, index (index)}
            <option value={index}>{legLabel(pass, leg, index)}</option>
          {/each}
        </select>
      </div>
    {/if}

    {#if status}
      <p
        class={cn('text-sm', {
          'text-destructive': statusTone === 'error',
          'text-yellow-600 dark:text-yellow-500': statusTone === 'warning',
          'text-muted-foreground': statusTone === 'success',
        })}
        role="status"
      >
        {status}
      </p>
    {/if}
  </div>
</div>
