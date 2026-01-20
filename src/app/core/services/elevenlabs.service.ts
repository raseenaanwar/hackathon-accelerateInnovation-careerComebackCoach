import { Injectable, signal, PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { environment } from '@env/environment';
import { HttpClient } from '@angular/common/http';
import { RateLimiterService } from './rate-limiter.service';

@Injectable({
    providedIn: 'root'
})
export class ElevenLabsService {
    private http = inject(HttpClient);
    private platformId = inject(PLATFORM_ID);
    private isBrowser = isPlatformBrowser(this.platformId);
    // Mic Stream State
    // Mic Stream State
    private mediaStream: MediaStream | null = null;
    private inputAudioContext: AudioContext | null = null; // Renamed to avoid collision
    private workletNode: AudioWorkletNode | null = null;
    private source: MediaStreamAudioSourceNode | null = null;
    private socket: WebSocket | null = null;

    // Signals to track state
    public isConnected = signal(false);
    public isListening = signal(false); // Used to show mic active state
    public isSpeaking = signal(false); // Tracks if Agent is speaking

    // API CONFIG - TODO: Move to environment variables for production
    private readonly API_KEY = environment.elevenLabsApiKey; // User to replace this

    // Helper to check for demo mode
    private isDemoMode(): boolean {
        const isDemo = this.API_KEY === 'YOUR_ELEVENLABS_API_KEY' || !this.API_KEY;
        if (isDemo) {
            console.log('ElevenLabsService: Demo Mode Active. Key:', this.API_KEY ? (this.API_KEY.substring(0, 3) + '...') : 'undefined/empty');
        }
        return isDemo;
    }

    public get isConfigured(): boolean {
        return !this.isDemoMode();
    }

    private rateLimiter = inject(RateLimiterService);

    /**
     * Converts text to speech using ElevenLabs API
     * Returns a URL to the audio blob
     */
    async textToSpeech(text: string, voiceId: string = '21m00Tcm4TlvDq8ikWAM'): Promise<string> {
        if (!this.isBrowser) return '';

        // Rate Limit: 1 request every 3 seconds to prevent rapid-fire API calls
        if (!this.rateLimiter.isAllowed('elevenlabs-tts', 1, 3000)) {
            console.warn('ElevenLabs TTS: Throttled request.');
            return '';
        }

        // DEMO DATA: Simulate TTS in demo mode
        if (this.isDemoMode()) {
            console.log('ElevenLabs Service: Demo Mode active for TTS.');
            // Return empty string to signal component to skip playback or mock it
            // Attempting to return a valid but silent blob to prevent errors if we wanted
            return '';
        }

        try {
            const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
                method: 'POST',
                headers: {
                    'xi-api-key': this.API_KEY,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    text,
                    model_id: 'eleven_turbo_v2_5',
                    voice_settings: {
                        stability: 0.5,
                        similarity_boost: 0.75
                    }
                })
            });

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(errorData.detail?.message || 'TTS request failed');
            }

            const blob = await response.blob();
            return URL.createObjectURL(blob);
        } catch (error: any) {
            // Check for specific permission errors to avoid spamming the console
            if (error.message?.includes('permission') || error.message?.includes('Unauthorized') || error.message?.includes('401')) {
                console.warn('ElevenLabs TTS: Permission/Auth error. Returning silent fallback.');
                // Return empty string to signal failure gracefully
                return '';
            }

            console.error('ElevenLabs TTS Error:', error);
            // Fallback to avoid breaking UI flow
            return '';
        }
    }

    /**
     * Connects to ElevenLabs Conversational AI (Agents) via WebSocket
     * This fulfills the hackathon requirement for "Voice-driven" interaction.
     */
    /**
     * Helper to get a signed URL for secure WebSocket connection
     */
    private async getSignedUrl(agentId: string): Promise<string> {
        const apiKey = this.API_KEY || '';
        const maskedKey = apiKey.substring(0, 4) + '...' + apiKey.substring(apiKey.length - 4);
        console.log(`Getting Signed URL for Agent: ${agentId}, using Key: ${maskedKey}, Length: ${apiKey.length}`);

        const response = await fetch(`https://api.elevenlabs.io/v1/convai/conversation/get_signed_url?agent_id=${agentId}`, {
            method: 'GET',
            headers: {
                'xi-api-key': apiKey
            }
        });

        if (!response.ok) {
            console.error(`ElevenLabs Signed URL Failed: ${response.status} ${response.statusText}`);
            try {
                const errorBody = await response.text();
                console.error('Error Body:', errorBody);
            } catch (e) {
                console.error('Could not read error body');
            }
            throw new Error('Failed to obtain signed URL. Check API Key.');
        }
        
        const data = await response.json();
        return data.signed_url;
    }

    async startConversation(agentId: string, dynamicVariables?: Record<string, string>): Promise<void> {
        if (!this.isBrowser) return;

        // DEMO DATA: Simulate Connection
        if (this.isDemoMode() || agentId === 'YOUR_AGENT_ID_HERE') {
            console.warn('ElevenLabs Service: Demo Mode active for Voice Interview.');
            this.isConnected.set(true);

            // Simulate agent "speaking" periodically to demonstrate UI
            setTimeout(() => {
                this.isSpeaking.set(true);
                setTimeout(() => this.isSpeaking.set(false), 3000);
            }, 2000);

            return Promise.resolve();
        }

        try {
            // 1. Get Signed URL
            const signedUrl = await this.getSignedUrl(agentId);
            
            // 2. Prepare WebSocket URL with dynamic variables
            const wsUrl = new URL(signedUrl);
            if (dynamicVariables) {
                Object.entries(dynamicVariables).forEach(([key, value]) => {
                    wsUrl.searchParams.append(key, value);
                });
            }
            // Enable client events for debugging
            wsUrl.searchParams.append('enable_logging', 'true');

            return new Promise((resolve, reject) => {
                this.socket = new WebSocket(wsUrl.toString());

                this.socket.onopen = async () => {
                    console.log('Connected to ElevenLabs ConvAI');
                    this.isConnected.set(true);
                    
                    // START MICROPHONE IMMEDIATELY
                    await this.startMicrophone();
                    
                    // FORCE AGENT TO SPEAK FIRST
                    // This verifies if output audio works, independent of input.
                    this.sendTextMessage("Hello, I am ready for the interview.");

                    resolve();
                };

                this.socket.onmessage = (event: MessageEvent) => {
                    const message = JSON.parse(event.data);
                    // console.log('ElevenLabs Message:', message.type); // Debug log
                    this.handleSocketMessage(message);
                };

                this.socket.onerror = (error: Event) => {
                    console.error('ElevenLabs WebSocket Error:', error);
                    if (!this.isConnected()) {
                        reject(error);
                    }
                };

                this.socket.onclose = (event: CloseEvent) => {
                    console.log('ElevenLabs Connection Closed', event.code, event.reason);
                    this.stopMicrophone(); // Ensure mic is killed
                    this.isConnected.set(false);
                    this.isSpeaking.set(false);
                    this.isListening.set(false);
                };
            });

        } catch (error) {
            console.error('Connection Setup Error:', error);
            throw error;
        }
    }

    /**
     * Send client audio to the Agent
     * Expects Base64 encoded audio chunk
     */
    sendAudioChunk(base64Audio: string): void {
        if (this.socket && this.socket.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify({
                user_audio_chunk: base64Audio
            }));
        }
    }

    /**
     * Send text message to the Agent (e.g. to force a turn or greet)
     */
    sendTextMessage(text: string): void {
        if (this.socket && this.socket.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify({
                text: text
            }));
        }
    }


    /**
     * Ends the conversation
     */
    endConversation(): void {
        this.stopMicrophone();
        if (this.socket) {
            this.socket.close();
            this.socket = null;
        }
        this.isConnected.set(false);
        this.isSpeaking.set(false);
        this.isListening.set(false);
    }

    /**
     * CAPTURE MICROPHONE AUDIO
     * Resamples to 16kHz mono and streams base64 to WebSocket
     * Uses AudioWorklet for performance and to avoid Deprecation warnings of ScriptProcessor
     */
    private async startMicrophone() {
        if (!this.isBrowser) return;
        try {
            this.mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            this.isListening.set(true);

            // Initialize Audio Context for resampling
            const AudioCtor = window.AudioContext || (window as any).webkitAudioContext;
            this.inputAudioContext = new AudioCtor({ sampleRate: 16000 }); // Downsample to 16kHz for ElevenLabs
            
            this.source = this.inputAudioContext.createMediaStreamSource(this.mediaStream);
            
            // WORKLET CODE: Buffers ~256ms of audio (4096 samples at 16kHz)
            const workletCode = `
                class MicProcessor extends AudioWorkletProcessor {
                    constructor() {
                        super();
                        this.bufferSize = 4096;
                        this.buffer = new Float32Array(this.bufferSize);
                        this.bytesWritten = 0;
                    }
                    process(inputs) {
                        const input = inputs[0];
                        if (input && input.length > 0) {
                            const inputChannel = input[0];
                            let inputIndex = 0;
                            while (inputIndex < inputChannel.length) {
                                const spaceRemaining = this.bufferSize - this.bytesWritten;
                                const copyAmount = Math.min(spaceRemaining, inputChannel.length - inputIndex);
                                this.buffer.set(inputChannel.subarray(inputIndex, inputIndex + copyAmount), this.bytesWritten);
                                this.bytesWritten += copyAmount;
                                inputIndex += copyAmount;
                                if (this.bytesWritten >= this.bufferSize) {
                                    this.port.postMessage(this.buffer.slice());
                                    this.bytesWritten = 0;
                                }
                            }
                        }
                        return true;
                    }
                }
                registerProcessor('mic-processor', MicProcessor);
            `;

            const blob = new Blob([workletCode], { type: 'application/javascript' });
            const workletUrl = URL.createObjectURL(blob);

            try {
                await this.inputAudioContext.audioWorklet.addModule(workletUrl);
                
                this.workletNode = new AudioWorkletNode(this.inputAudioContext, 'mic-processor');
                
                this.workletNode.port.onmessage = (event) => {
                    if (!this.isConnected()) return;
                    const inputData: Float32Array = event.data;
                    const pcmData = this.floatTo16BitPCM(inputData);
                    const base64Audio = this.arrayBufferToBase64(pcmData);
                    this.sendAudioChunk(base64Audio);
                };

                this.source.connect(this.workletNode);
                this.workletNode.connect(this.inputAudioContext.destination);

            } catch (workletError) {
                console.error('AudioWorklet setup failed', workletError);
                // Fallback or cleanup could happen here
            }

        } catch (err) {
            console.error('Microphone Error:', err);
            this.isListening.set(false);
        }
    }

    private stopMicrophone() {
        if (this.mediaStream) {
            this.mediaStream.getTracks().forEach(track => track.stop());
            this.mediaStream = null;
        }
        if (this.workletNode) {
            this.workletNode.disconnect();
            this.workletNode = null;
        }
        if (this.source) {
            this.source.disconnect();
            this.source = null;
        }
        if (this.inputAudioContext) {
            this.inputAudioContext.close();
            this.inputAudioContext = null;
        }
        this.isListening.set(false);
    }

    // Helper: Float32Array to Int16Array
    private floatTo16BitPCM(input: Float32Array): ArrayBuffer {
        const output = new DataView(new ArrayBuffer(input.length * 2));
        for (let i = 0; i < input.length; i++) {
            let s = Math.max(-1, Math.min(1, input[i]));
            // s = s < 0 ? s * 0x8000 : s * 0x7FFF;
            s = s < 0 ? s * 32768 : s * 32767;
            output.setInt16(i * 2, s, true); // Little endian
        }
        return output.buffer;
    }

    // Helper: ArrayBuffer to Base64
    private arrayBufferToBase64(buffer: ArrayBuffer): string {
        let binary = '';
        const bytes = new Uint8Array(buffer);
        const len = bytes.byteLength;
        for (let i = 0; i < len; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return window.btoa(binary);
    }

    private handleSocketMessage(message: any): void {
        // Handle various event types from ElevenLabs ConvAI
        // Documentation: https://elevenlabs.io/docs/conversational-ai/websocket
        console.log('[ElevenLabs] Received Event:', message.type);

        switch (message.type) {
            case 'agent_response':
                // Received audio chunk from agent
                if (message.audio_event?.audio_base_64) {
                    console.log('[ElevenLabs] Received Audio Chunk, length:', message.audio_event.audio_base_64.length);
                    this.playAudioChunk(message.audio_event.audio_base_64);
                } else {
                    console.warn('[ElevenLabs] agent_response received but NO audio_base_64 found.');
                }
                break;

            case 'agent_start_talking':
                console.log('[ElevenLabs] Agent Started Talking');
                this.isSpeaking.set(true);
                break;

            case 'agent_stop_talking':
                console.log('[ElevenLabs] Agent Stopped Talking');
                this.isSpeaking.set(false);
                break;

            case 'im_alive':
                // Keepalive / ping
                // console.log('[ElevenLabs] Keepalive (im_alive)');
                break;
                
            case 'client_tool_call': 
                 console.log('[ElevenLabs] Tool Call:', message);
                 break;

            default:
                console.log('[ElevenLabs] Unhandled event:', message);
                break;
        }
    }

    // Simple audio queue to play chunks smoothly
    private audioContext: AudioContext | null = null;

    private async playAudioChunk(base64Audio: string) {
        if (!this.isBrowser) return;

        try {
            if (!this.audioContext) {
                const AudioCtor = window.AudioContext || (window as any).webkitAudioContext;
                if (AudioCtor) {
                    this.audioContext = new AudioCtor();
                }
            }
            if (!this.audioContext) return;

            // Auto-resume if suspended (browser autoplay policy)
            if (this.audioContext.state === 'suspended') {
                await this.audioContext.resume();
            }

            // Decode audio
            const audioData = atob(base64Audio);
            const arrayBuffer = new ArrayBuffer(audioData.length);
            const view = new Uint8Array(arrayBuffer);
            for (let i = 0; i < audioData.length; i++) {
                view[i] = audioData.charCodeAt(i);
            }

            const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
            this.playBuffer(audioBuffer);
        } catch (err) {
            console.error('Error playing audio chunk:', err);
        }
    }

    private playBuffer(buffer: AudioBuffer) {
        if (!this.audioContext) return;

        const source = this.audioContext.createBufferSource();
        source.buffer = buffer;
        source.connect(this.audioContext.destination);
        source.start(0);

        // Ensure "isSpeaking" is true while audio plays (fallback if events fail)
        if (!this.isSpeaking()) this.isSpeaking.set(true);
        source.onended = () => {
            // We rely on agent_stop_talking event usually, but this is a backup
        };
    }
}
