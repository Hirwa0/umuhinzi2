import { GoogleGenAI, Type } from "@google/genai";

export { Type };

let runtimeToken: string | null = null;
let isInitializing = false;

async function fetchRuntimeConfig() {
  if (runtimeToken) return runtimeToken;
  try {
    const res = await fetch('/api/ai-config');
    if (res.ok) {
      const data = await res.json();
      runtimeToken = data.apiKey;
    }
  } catch (e) {
    console.warn("Failed to fetch runtime AI config:", e);
  }
  return runtimeToken;
}

/**
 * Get the current API token, checking environment variants and runtime fallback
 */
export async function getAppEngineToken(): Promise<string> {
  const buildToken = (typeof process !== 'undefined' ? process.env?.GEMINI_API_KEY : null) || 
                     (import.meta as any).env?.VITE_GEMINI_API_KEY || 
                     (import.meta as any).env?.VITE_APP_ENGINE_TOKEN || 
                     "";
  
  if (buildToken) return buildToken;
  return await fetchRuntimeConfig() || "";
}

const ENGINE_MODEL = "gemini-3-flash-preview";

// Initialize late to ensure env vars are populated
let aiClient: GoogleGenAI | null = null;

async function getAiClient(): Promise<GoogleGenAI> {
  const currentToken = await getAppEngineToken();
  
  if (!currentToken) {
    throw new Error("AI Engine is not configured. Please ensure GEMINI_API_KEY is set in the environment.");
  }

  if (!aiClient) {
    aiClient = new GoogleGenAI({ apiKey: currentToken });
  }
  return aiClient;
}

export const isAiConfigured = async () => !!(await getAppEngineToken());

/**
 * Intelligent Engine Integration for UMUHINZI AI
 */
export async function callEngine<T = any>(
  fn: (ai: GoogleGenAI, model: string) => Promise<T>,
  retries = 5,
  delay = 1500,
  onBusyState?: (busy: boolean) => void,
  isInternalRetry = false
): Promise<T> {
  if (!(await isAiConfigured())) {
    throw new Error("AI Setup Required: GEMINI_API_KEY is not set in environment variables.");
  }

  try {
    const ai = await getAiClient();
    if (!isInternalRetry) onBusyState?.(true);
    return await fn(ai, ENGINE_MODEL);
  } catch (error: any) {
    console.error("Engine Call Failure:", error);
    
    // Detect key failure modes
    const errorMsg = error?.message?.toLowerCase() || "";
    const isRateLimit = errorMsg.includes('429') || errorMsg.includes('resource_exhausted') || error?.status === 429;
    const isAuthError = errorMsg.includes('api_key_invalid') || errorMsg.includes('401') || error?.status === 401;
    const isOverload = errorMsg.includes('503') || errorMsg.includes('504') || errorMsg.includes('overloaded') || error?.status === 503;
    const isNetworkError = errorMsg.includes('failed to fetch') || errorMsg.includes('network error');
    
    if (isAuthError) {
      throw new Error("AI Authentication Failed: The API key provided is invalid. Please check your hosting environment variables (GEMINI_API_KEY).");
    }

    if ((isRateLimit || isOverload || isNetworkError) && retries > 0) {
      // Exponential backoff with a bit of randomness to avoid thundering herd if multiple users refresh
      const waitTime = delay + Math.random() * 500;
      console.warn(`AI Engine busy (${error?.status || 'network'}). Retrying in ${Math.round(waitTime)}ms... (${retries} retries left)`);
      await new Promise(resolve => setTimeout(resolve, waitTime));
      // Recursive retry with increasing delay
      return callEngine(fn, retries - 1, delay * 2, onBusyState, true);
    }
    
    // Formulate clean error for UI
    const statusText = error?.status ? `[Error ${error.status}] ` : "";
    const cleanMsg = error?.message?.replace(/\[.*?\]/g, '').trim() || "The AI is processing another request. Please try again in 5 seconds.";
    throw new Error(`${statusText}${cleanMsg}`);
  } finally {
    if (!isInternalRetry) onBusyState?.(false);
  }
}

/**
 * Optimized result parser for engine responses
 */
export function parseEngineResponse(response: any): any {
  try {
    if (!response) return "";
    // Extract text from potential response formats
    let text = "";
    if (typeof response.text === 'function') {
      text = response.text();
    } else if (response.text && typeof response.text === 'string') {
      text = response.text;
    } else if (typeof response === 'string') {
      text = response;
    } else {
      text = JSON.stringify(response);
    }

    // Heuristic for JSON extraction: find first { or [ and last } or ]
    const firstBrace = text.indexOf('{');
    const firstBracket = text.indexOf('[');
    let start = -1;
    let end = -1;

    if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
      start = firstBrace;
      end = text.lastIndexOf('}');
    } else if (firstBracket !== -1) {
      start = firstBracket;
      end = text.lastIndexOf(']');
    }

    if (start !== -1 && end !== -1 && end > start) {
      const jsonContent = text.substring(start, end + 1);
      try {
        return JSON.parse(jsonContent);
      } catch (parseErr) {
        console.warn("Partial JSON match failed to parse, falling back to regex", parseErr);
      }
    }

    // Fallback: simple text return
    return text;
  } catch (e) {
    console.error("Result parsing failed", e);
    return response;
  }
}

/**
 * Generate an image using nano banana
 */
export async function generateEngineImage(prompt: string, onBusyState?: (busy: boolean) => void): Promise<string | null> {
  try {
    onBusyState?.(true);
    const response = await callEngine(async (aiInstance) => {
      return await aiInstance.models.generateContent({
        model: 'gemini-2.5-flash-image',
        contents: { parts: [{ text: prompt }] },
        config: {
          imageConfig: {
            aspectRatio: "1:1",
            imageSize: "1K"
          }
        }
      });
    }, 3, 2000, undefined); 

    if (response.candidates?.[0]?.content?.parts) {
      for (const part of response.candidates[0].content.parts) {
        if (part.inlineData) {
          return `data:image/png;base64,${part.inlineData.data}`;
        }
      }
    }
    return null;
  } catch (error) {
    console.error("Image generation failed:", error);
    return null;
  } finally {
    onBusyState?.(false);
  }
}
