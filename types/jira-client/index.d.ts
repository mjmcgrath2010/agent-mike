declare module "jira-client" {
  export interface IssueObject {
    key: string;
  }

  export default class JiraClient {
    constructor(options: any);
    addNewIssue(issue: any): Promise<IssueObject>;
  }
}
