import { useAgent } from '../../context/AgentContext';
import { Button } from '../ui/Button';
export function OnboardingView() {
  const { post } = useAgent();
  return (
    <section
      className="onboarding grid flex-1 place-items-center overflow-auto p-4"
      aria-labelledby="onboardingTitle"
    >
      <div className="onboardingCard">
        <h1 id="onboardingTitle">Let’s get your agent ready</h1>
        <p>Connect an NVIDIA API key to start chatting. It only takes a moment:</p>
        <ol className="onboardingSteps">
          <li>
            <span className="onboardingStepNumber">1</span>
            <span>
              Sign in to NVIDIA Build or create an account. Complete the email and mobile number
              verification if prompted.
            </span>
          </li>
          <li>
            <span className="onboardingStepNumber">2</span>
            <span>On the API keys page, create a new key and copy it. Keep the key private.</span>
          </li>
          <li>
            <span className="onboardingStepNumber">3</span>
            <span>
              Return here, paste your key into the secure prompt, and you’re ready to chat.
            </span>
          </li>
        </ol>
        <div className="onboardingActions">
          <Button variant="primary" onClick={() => post({ type: 'openApiKeyPage' })}>
            Open NVIDIA API keys
          </Button>
          <Button onClick={() => post({ type: 'setKey' })}>I have a key — enter it</Button>
        </div>
        <p className="onboardingPrivacy">
          Your key is stored in VS Code Secret Storage and is never shown in the chat.
        </p>
      </div>
    </section>
  );
}
