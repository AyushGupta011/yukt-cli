import { FileMetadata } from './scanner.js';

export interface RelevanceScore {
  path: string;
  score: number;
  reasons: string[];
}

export class RelevanceRanker {
  rank(files: FileMetadata[], query: string, options?: { changedFiles?: string[]; mentionedFiles?: string[] }): RelevanceScore[] {
    const scores: RelevanceScore[] = [];
    const lowerQuery = query.toLowerCase();
    
    for (const file of files) {
      let score = 0;
      const reasons: string[] = [];
      const lowerPath = file.relativePath.toLowerCase();

      // Mentioned files are very highly scored
      if (options?.mentionedFiles?.some(m => lowerPath.includes(m.toLowerCase()))) {
        score += 50;
        reasons.push('Explicitly mentioned');
      }

      // Changed files are highly scored
      if (options?.changedFiles?.some(m => lowerPath.includes(m.toLowerCase()))) {
        score += 20;
        reasons.push('Recently changed');
      }

      // Query word matches in filename
      const queryWords = lowerQuery.split(/\\s+/);
      for (const word of queryWords) {
        if (word.length > 2 && lowerPath.includes(word)) {
          score += 10;
          reasons.push(`Path matches query word: ${word}`);
        }
      }

      // Important file types
      if (file.isConfig) {
        score += 5;
        reasons.push('Configuration file');
      }

      if (score > 0) {
        scores.push({ path: file.path, score, reasons });
      }
    }

    return scores.sort((a, b) => b.score - a.score);
  }
}
