# Agents — cei trei specialiști AI

Acest folder conține execuția OpenAI și adaptarea server-side A2A în `executors.py`.

## Roluri

- **Design:** interpretează cerințe și selecții, consultă proiectul/catalogul/regulile și propune modificări prin tools.
- **Pricing:** evaluează complexitatea și manopera excepțională pe versiunea și datele verificate ale estimării; nu calculează independent prețul final.
- **Documentation & Execution:** citește versiunea acceptată, analizează lipsurile și coordonează exporturile; nu autorizează producția.

## Flux de execuție

1. `server:create_agent_app` citește `AGENT_ROLE` și montează Agent Card și endpointul A2A pentru acel rol. Fiecare agent rulează în propriul proces.
2. `FurnitureExecutor` creează actualizările de lifecycle ale taskului și citește cererea autorizată.
3. `execute_openai` verifică grantul și execuția persistentă, apoi deschide clientul MCP HTTP.
4. Sunt oferite modelului numai tools permise rolului. Tokenul de execuție este injectat server-side, nu oferit modelului.
5. Fiecare apel OpenAI rezervă quota; usage-ul este reconciliat la răspuns sau conservator la eșec incert.
6. Tool calls sunt executate prin MCP, iar rezultatele revin în conversația agentului, în limita numărului de pași.
7. Răspunsul final este validat cu schema rolului și publicat ca artefact A2A. Taskul și rezultatele sunt persistate.

Prompts, outputul brut al tools și erorile private nu sunt transmise automat în fluxul public. Limitele de timp, output și pași sunt configurate în `core/config.py`.

Clientul care deleagă către agenți se află în [workflows/](../workflows/README.md); instrumentele sunt în [protocols/](../protocols/README.md).
