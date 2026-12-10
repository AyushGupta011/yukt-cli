export interface TaskMemory {
  task: string;
  decisions: string[];
  filesInspected: string[];
  filesModified: string[];
  testsExecuted: string[];
  errorsEncountered: string[];
  errorsResolved: string[];
  remainingIssues: string[];
  constraints: string[];
}

export class ContextMemory {
  private memory: TaskMemory = {
    task: '',
    decisions: [],
    filesInspected: [],
    filesModified: [],
    testsExecuted: [],
    errorsEncountered: [],
    errorsResolved: [],
    remainingIssues: [],
    constraints: []
  };
  
  setTask(task: string): void {
    this.memory.task = task;
  }

  addDecision(decision: string): void {
    this.memory.decisions.push(decision);
  }

  addFileInspected(file: string): void {
    if (!this.memory.filesInspected.includes(file)) {
      this.memory.filesInspected.push(file);
    }
  }

  addFileModified(file: string): void {
    if (!this.memory.filesModified.includes(file)) {
      this.memory.filesModified.push(file);
    }
  }

  addTestExecuted(test: string): void {
    this.memory.testsExecuted.push(test);
  }

  addError(error: string): void {
    this.memory.errorsEncountered.push(error);
  }

  resolveError(error: string): void {
    this.memory.errorsResolved.push(error);
  }

  addIssue(issue: string): void {
    this.memory.remainingIssues.push(issue);
  }

  addConstraint(constraint: string): void {
    this.memory.constraints.push(constraint);
  }
  
  toSummary(): string {
    return `
Task: ${this.memory.task}
Decisions: ${this.memory.decisions.join('; ')}
Files Modified: ${this.memory.filesModified.join(', ')}
Remaining Issues: ${this.memory.remainingIssues.join('; ')}
`.trim();
  }

  getMemory(): TaskMemory {
    return { ...this.memory };
  }
}
