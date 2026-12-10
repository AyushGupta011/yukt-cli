export class FreshnessDetector {
  private keywords: string[] = [
    'latest', 'current', 'today', 'new version', 'updated', 
    'recent', 'security vulnerability', 'package version', 
    'documentation', 'release', 'changelog', 'cve', 'advisory'
  ];
  
  requiresFreshInfo(query: string): { required: boolean; topics: string[] } {
    const lowerQuery = query.toLowerCase();
    const topics: string[] = [];
    
    for (const kw of this.keywords) {
      if (lowerQuery.includes(kw)) {
        topics.push(kw);
      }
    }
    
    return {
      required: topics.length > 0,
      topics
    };
  }
}
