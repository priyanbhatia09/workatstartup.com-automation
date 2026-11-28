import { Ollama } from "ollama";
import prisma from "#services/prisma";
import { createHash } from "node:crypto";

export class AiService {
  private ollama: Ollama;
  private modelGeneration: string;
  private modelPersona: string;
  private modelEmbedding: string;
  private titleThreshold = 0.35;
  private descriptionThreshold = 0.40;

  constructor() {
    this.ollama = new Ollama({
      host: process.env.OLLAMA_HOST || "http://127.0.0.1:11434",
    });
    this.modelGeneration =
      process.env.OLLAMA_MODEL_GENERATION || "gemma3:4b";
    this.modelPersona =
      process.env.OLLAMA_MODEL_PERSONA || "gemma3:4b";
    this.modelEmbedding =
      process.env.OLLAMA_MODEL_EMBEDDING || "qwen3-embedding:0.6b";
  }

  private async runChat(
    preferredModel: string,
    prompt: string,
    options: { temperature: number; num_predict: number },
  ): Promise<{ content: string; modelUsed: string }> {
    const candidates = Array.from(
      new Set([preferredModel, this.modelGeneration, "qwen3.5:2b"]),
    );

    for (const model of candidates) {
      try {
        const res = await this.ollama.chat({
          model,
          ...(model.includes("qwen3") ? { think: false } : {}),
          messages: [{ role: "user", content: prompt }],
          options,
        });
        const content = res.message.content?.trim() || "";
        if (content) {
          return { content, modelUsed: model };
        }
      } catch (err: any) {
        const msg = err?.message || String(err);
        if (msg.includes("not found") || err?.status_code === 404) {
          console.warn(
            `[AI] Model ${model} not available yet, trying next fallback...`,
          );
          continue;
        }
        throw err;
      }
    }
    return { content: "", modelUsed: preferredModel };
  }

  private cosineSimilarity(vecA: number[], vecB: number[]): number {
    const dotProduct = vecA.reduce((sum, a, i) => sum + a * vecB[i], 0);
    const magnitudeA = Math.sqrt(vecA.reduce((sum, a) => sum + a * a, 0));
    const magnitudeB = Math.sqrt(vecB.reduce((sum, b) => sum + b * b, 0));
    if (magnitudeA === 0 || magnitudeB === 0) return 0;
    return dotProduct / (magnitudeA * magnitudeB);
  }

  private normalizeEmbeddingText(text: string): string {
    return text.trim().replace(/\s+/g, " ");
  }

  private getEmbeddingHash(normalizedText: string): string {
    return createHash("sha256").update(normalizedText).digest("hex");
  }

  async getOrCreateCachedEmbedding(text: string): Promise<number[]> {
    const normalizedText = this.normalizeEmbeddingText(text);
    if (!normalizedText) return [];

    const textHash = this.getEmbeddingHash(normalizedText);

    try {
      const rows = await prisma.$queryRaw<Array<{ embedding: string }>>`
        SELECT embedding::text FROM "JobTextEmbedding"
        WHERE model = ${this.modelEmbedding} AND "textHash" = ${textHash}
        LIMIT 1
      `;
      if (rows && rows.length > 0 && rows[0]?.embedding) {
        const parsed = JSON.parse(rows[0].embedding);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Continue to embedding generation if cache query fails
    }

    const embedding = await this.getEmbedding(normalizedText);
    if (embedding.length === 0) {
      return [];
    }

    try {
      const vectorStr = `[${embedding.join(",")}]`;
      await prisma.$executeRaw`
        INSERT INTO "JobTextEmbedding" (id, model, "textHash", "normalizedText", embedding, "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), ${this.modelEmbedding}, ${textHash}, ${normalizedText}, ${vectorStr}::vector, NOW(), NOW())
        ON CONFLICT (model, "textHash") DO UPDATE SET "normalizedText" = ${normalizedText}, embedding = ${vectorStr}::vector, "updatedAt" = NOW()
      `;
    } catch (error) {
      console.error("Failed to persist job embedding cache:", error);
    }

    return embedding;
  }

  async getEmbedding(text: string): Promise<number[]> {
    try {
      const response = await this.ollama.embed({
        model: this.modelEmbedding,
        input: text,
      });
      return response.embeddings[0];
    } catch (error) {
      console.error("Ollama embedding error:", error);
      return [];
    }
  }

  async isJobTitleRelevant(
    jobTitle: string,
    userProfileEmbedding: number[],
  ): Promise<{ relevant: boolean; score: number }> {
    const lower = jobTitle.toLowerCase();

    // Instant match for tech & software roles matching user's profile
    const techRegex =
      /\b(software|developer|engineer|sde|frontend|front-end|backend|back-end|fullstack|full-stack|full stack|python|web|ml|ai|machine learning|data engineer|devops|cloud|react|node|golang|java|c\+\+|embedded|platform|systems|infrastructure)\b/i;
    const nonTechRegex =
      /\b(sales|account executive|accountant|accounting|hr|human resources|recruiter|recruiting|talent acquisition|nurse|nursing|legal|counsel|attorney|customer support|customer success|office manager|operations lead|operations manager)\b/i;

    if (nonTechRegex.test(lower) && !techRegex.test(lower)) {
      return { relevant: false, score: 20 };
    }

    try {
      const titleEmbedding = await this.getOrCreateCachedEmbedding(jobTitle);

      let similarity = 0;
      if (titleEmbedding.length > 0 && userProfileEmbedding.length > 0) {
        similarity = this.cosineSimilarity(
          titleEmbedding,
          userProfileEmbedding,
        );
      }

      // If title clearly matches tech keywords, boost relevance
      if (techRegex.test(lower)) {
        const score = Math.max(Math.round(similarity * 100), 75);
        return { relevant: true, score };
      }

      const isRelevant = similarity >= this.titleThreshold;
      return {
        relevant: isRelevant,
        score: Math.round(similarity * 100),
      };
    } catch (error) {
      console.error("Ollama isJobTitleRelevant error:", error);
      if (techRegex.test(lower)) {
        return { relevant: true, score: 80 };
      }
      return { relevant: false, score: -1 };
    }
  }

  async isJobRelevant(
    jobDescription: string,
    userProfileEmbedding: number[],
  ): Promise<{ relevant: boolean; score: number }> {
    try {
      const descriptionEmbedding =
        await this.getOrCreateCachedEmbedding(jobDescription);

      if (
        descriptionEmbedding.length === 0 ||
        userProfileEmbedding.length === 0
      ) {
        return { relevant: true, score: -1 };
      }

      const similarity = this.cosineSimilarity(
        descriptionEmbedding,
        userProfileEmbedding,
      );
      const isRelevant = similarity >= this.descriptionThreshold;

      return { relevant: isRelevant, score: Math.round(similarity * 100) };
    } catch (error) {
      console.error("Ollama isJobRelevant error:", error);
      return { relevant: true, score: -1 };
    }
  }

  async generateApplication(
    jobDescription: string,
    userProfile: string,
    userPersona?: string,
  ): Promise<string> {
    const personaSection = userPersona
      ? `\nGEMMA ANALYZED CANDIDATE PERSONA & IDEAL FIT:\n${userPersona.slice(0, 1500)}\n`
      : "";

    const prompt = `You are a talented software engineer writing a personalized note to reach out to the founders/hiring team for a job on WorkAtAStartup.
Write a concise, natural, and compelling message (1-2 paragraphs, around 80-140 words) that:
1. Explains why you are genuinely interested in what this specific company is building.
2. Uses your analyzed persona positioning AND directly highlights concrete skills, metrics, and projects from your resume that solve what the founders need.
3. Keeps a friendly, confident engineer tone (sound human, not robotic).

Do not include headers, subject lines, dates, or formal letter sign-offs.
${personaSection}
CANDIDATE RESUME:
${userProfile.slice(0, 3000)}

JOB & COMPANY DESCRIPTION:
${jobDescription.slice(0, 3000)}

Write the message for the founders now:`;

    console.log("\n================ [AI APPLICATION GENERATION] ================");
    if (userPersona) {
      console.log(
        `[GEMMA ANALYZED PERSONA (${userPersona.length} chars)]:\n${userPersona}`,
      );
      console.log("-------------------------------------------------------------");
    }
    console.log(
      `[USER PROFILE DATA (${userProfile.length} chars)]:\n${userProfile.slice(0, 3000)}`,
    );
    console.log(
      `-------------------------------------------------------------\n[JOB DESCRIPTION PREVIEW (${jobDescription.length} chars)]:\n${jobDescription.slice(0, 500)}...`,
    );

    try {
      const { content, modelUsed } = await this.runChat(
        this.modelGeneration,
        prompt,
        { temperature: 0.7, num_predict: 350 },
      );
      if (content && content.length >= 50) {
        console.log(
          `-------------------------------------------------------------\n[GENERATED FOUNDER APPLICATION via ${modelUsed} (${content.length} chars)]:\n${content}`,
        );
        console.log("=============================================================\n");
        return content;
      }
      const fallback = `Hi! I came across your job opening and was really impressed by what you're building. With my background in full stack development, Python, and building scalable systems, I'd love to contribute to your team. Let's connect!`;
      console.log(
        `-------------------------------------------------------------\n[FALLBACK APPLICATION USED]:\n${fallback}`,
      );
      console.log("=============================================================\n");
      return fallback;
    } catch (error) {
      console.error("Ollama generateApplication error:", error);
      return `Hi! I saw your open role and am very interested in your work. Given my experience with Python, software engineering, and machine learning models, I believe I can make an immediate impact on your team.`;
    }
  }

  async generateJobPersona(resumeText: string): Promise<string> {
    if (!resumeText || resumeText.trim().length < 50) {
      return resumeText || "";
    }

    const prompt = `### ROLE
You are an expert Career Coach and Technical Recruiter specializing in Y Combinator startups (WorkAtAStartup).

### TASK
Analyze the candidate's RESUME deeply and output a rich **Target Job & Engineering Persona** that serves two purposes:
1. Accurate semantic vector matching (embedding) against Software Engineering, SDE, Full-Stack, Backend, and AI/ML job postings on WorkAtAStartup.
2. High-signal positioning summary for writing persuasive founder outreach applications.

### ANALYSIS STEPS
1. **Target Roles & Seniority**: Identify exact fitting roles strictly matching their graduation year and experience:
   - If graduation year is upcoming (e.g., 2026/2027) or formal full-time engineering experience is under 1-2 years, target **Software Development Engineer (SDE), Entry-Level / Junior Software Engineer, Software Engineering Intern, Backend Python/FastAPI Developer, Full Stack Engineer, or AI/ML Engineer** (never label them "Senior" or "Staff").
   - If 2-4 years full-time SWE experience, target Software Engineer / Mid-level Engineer.
   - If 5+ years full-time SWE experience, target Senior / Lead Engineer.
2. **Core Technical Stack & Engineering Strengths**: List the real production frameworks, languages, databases, and cloud tools proven in their work & projects.
3. **Quantifiable Impact & Startup Pitch**: Highlight concrete outcomes (e.g., 30% accuracy gains, 40% latency reductions, scaling teams/products) that YC founders care about.
4. **Ideal Startup Job Description**: Write a dense, keyword-rich description from a YC startup hiring perspective ("We are looking for a Software Engineer / Python & AI Developer with experience in...") so cosine-similarity vector matching scores strongly on relevant engineering roles.

### OUTPUT FORMAT
Return **ONLY** the cohesive persona & target job profile text (2-3 focused paragraphs). Do not include markdown headers, preamble, or JSON.

---

### INPUT RESUME
${resumeText}`;

    console.log("\n================ [GEMMA PERSONA ANALYSIS] ================");
    console.log(`[USER RESUME DATA (${resumeText.length} chars)]:\n${resumeText.slice(0, 2000)}`);

    try {
      const { content, modelUsed } = await this.runChat(
        this.modelPersona,
        prompt,
        { temperature: 0.3, num_predict: 450 },
      );
      if (content) {
        console.log(`[ANALYZED PERSONA via ${modelUsed}]:\n${content}`);
        console.log("==========================================================\n");
        return content;
      }
      return resumeText.slice(0, 2000);
    } catch (error) {
      console.error("Ollama generateJobPersona error:", error);
      return resumeText.slice(0, 2000);
    }
  }
}
