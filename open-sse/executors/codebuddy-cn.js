import { CODEBUDDY_CN } from "../config/codebuddy.js";
import { CodeBuddyChatExecutor } from "./codebuddy.js";

export class CodeBuddyExecutor extends CodeBuddyChatExecutor {
  constructor() {
    super(CODEBUDDY_CN);
  }
}

export default CodeBuddyExecutor;
