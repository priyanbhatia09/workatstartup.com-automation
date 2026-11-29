import { Ollama } from "ollama";
import prisma from "#services/prisma";
import { createHash } from "node:crypto";

export class AiService {
  private ollama: Ollama;
  private modelGeneration: string;
  private modelEmbedding: string;
  private titleThreshold = 0.35;
  private descriptionThreshold = 0.40;

  constructor() {
    this.ollama = new Ollama({
      host: process.env.OLLAMA_HOST || "http://127.0.0.1:11434",
    });
    this.modelGeneration = process.env.OLLAMA_MODEL_GENERATION || "gemma3:4b";
    this.modelEmbedding =
      process.env.OLLAMA_MODEL_EMBEDDING || "qwen3-embedding:0.6b";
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
  ): Promise<string> {
    const prompt = `You are a talented software engineer writing a personalized note to reach out to the founders/hiring team for a job on WorkAtAStartup.
Write a concise, natural, and compelling message (1-2 paragraphs, around 80-140 words) that:
1. Explains why you are genuinely interested in what this specific company is building.
2. Directly highlights the most relevant skills, projects, and technologies from your background that match their requirements.
3. Keeps a friendly, professional engineer tone (sound human, not robotic).

Do not include headers, subject lines, dates, or formal letter sign-offs.

CANDIDATE BACKGROUND & RESUME:
${userProfile.slice(0, 3000)}

JOB & COMPANY DESCRIPTION:
${jobDescription.slice(0, 3000)}

Write the message for the founders now:`;

    try {
      const response = await this.ollama.chat({
        model: this.modelGeneration,
        messages: [{ role: "user", content: prompt }],
        options: { temperature: 0.7, num_predict: 350 },
      });
      const content = response.message.content?.trim();
      if (content && content.length >= 50) return content;
      return `Hi! I came across your job opening and was really impressed by what you're building. With my background in full stack development, Python, and building scalable systems, I'd love to contribute to your team. Let's connect!`;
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
You are an expert Career Coach and Technical Recruiter with 20+ years of experience in matching candidates to their ideal roles.

### TASK
I will provide you with a candidate's RESUME.
Your goal is to write a **Hypothetical Job Description** that represents the **perfect, realistic next step** for this specific candidate. This text will be vector-embedded to search for matching jobs.

### CRITICAL INSTRUCTIONS (Follow in Order)

1. **Analyze Seniority (The Filter):**
   - **Student/Fresher:** If Education ends in the future (e.g., 2026+) OR experience is < 1 year, the target role **MUST** be "Intern", "Trainee", or "Entry-Level".
   - **Junior/Mid:** If experience is 1-4 years, the target role is "Developer", "Associate", or "Engineer".
   - **Senior/Lead:** If experience is 5+ years, the target role is "Senior", "Lead", or "Manager".
   - **Pivot:** If the candidate's recent projects/degrees differ from their past work history, prioritize the **NEW** skills (e.g., a Sales Manager pivoting to Data Science).

2. **Extract the "Power Keywords":**
   - Identify the top 3-5 hard skills they *actually* used in projects/work (not just listed in a "Skills" section).
   - Identify their domain focus (e.g., "Fintech", "Healthtech", "E-commerce") if apparent.

3. **Draft the Target Job Description:**
   - Write it from the employer's perspective ("We are looking for...").
   - Use standard industry terminology.
   - **Crucial:** Include constraints that match the user's resume (e.g., "Remote", "India", "Visa Sponsorship" if mentioned, or specific certifications).

### OUTPUT FORMAT
Return **ONLY** the hypothetical Job Description paragraph. Do not output your thinking process or JSON. Just the text to be embedded.

---

### INPUT RESUME
${resumeText}`;

    try {
      const response = await this.ollama.chat({
        model: this.modelGeneration,
        messages: [{ role: "user", content: prompt }],
        options: { temperature: 0.3, num_predict: 400 },
      });
      const content = response.message.content?.trim();
      if (content) return content;
      return resumeText.slice(0, 2000);
    } catch (error) {
      console.error("Ollama generateJobPersona error:", error);
      return resumeText.slice(0, 2000);
    }
  }
}
