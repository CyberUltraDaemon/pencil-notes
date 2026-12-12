// Built-in A-level suggestions for text boxes: when a line ends with a key
// term ("the use of auxins:", "osmosis is"), the app offers ways to carry on.
// Works offline. Short, exam-style wording (AQA / OCR / Edexcel level).

const T = (k, c) => ({ k: k.split('|'), c });

const TERMS = [
  // ---------------------------------------------------------------- biology
  T('auxin|auxins|iaa', ['are plant growth hormones made in the shoot and root tips', 'make shoot cells elongate: H⁺ ions are pumped into the cell wall, loosening it (acid growth)', 'cause phototropism: they move to the shaded side, which grows faster, so the shoot bends towards the light', 'maintain apical dominance by inhibiting the growth of side shoots']),
  T('gibberellin|gibberellins', ['are plant hormones that cause stem elongation between the nodes', 'trigger seed germination by switching on the genes for amylase, which breaks starch down into maltose']),
  T('enzyme|enzymes', ['are biological catalysts: globular proteins that lower the activation energy of a reaction', 'have an active site with a specific shape that is complementary to the substrate', 'work by induced fit: the active site changes shape slightly as the substrate binds, forming an enzyme-substrate complex']),
  T('competitive inhibitor|competitive inhibitors|competitive inhibition', ['have a similar shape to the substrate and bind to the active site, so fewer enzyme-substrate complexes form', 'can be overcome by increasing the substrate concentration']),
  T('non-competitive inhibitor|non-competitive inhibitors|non-competitive inhibition', ['bind away from the active site (at an allosteric site), changing the shape of the active site', 'cannot be overcome by adding more substrate']),
  T('osmosis', ['is the net movement of water molecules from a region of higher water potential to a region of lower water potential, across a partially permeable membrane', 'is passive: it needs no energy from ATP']),
  T('diffusion', ['is the net movement of particles from a region of higher concentration to a region of lower concentration', 'is passive: it needs no energy from ATP']),
  T('facilitated diffusion', ['is the passive movement of molecules down a concentration gradient through channel or carrier proteins', 'is used by large or polar molecules and ions that cannot pass through the phospholipid bilayer']),
  T('active transport', ['is the movement of molecules or ions against a concentration gradient, using carrier proteins and energy from ATP']),
  T('co-transport|cotransport', ['moves two substances together through a carrier protein: e.g. Na⁺ moves down its gradient into the cell, carrying glucose against its gradient']),
  T('mitosis', ['produces two genetically identical daughter cells with the same number of chromosomes as the parent cell', 'is used for growth, repair and asexual reproduction', 'has four stages: prophase, metaphase, anaphase and telophase']),
  T('meiosis', ['produces four genetically different haploid cells (gametes)', 'has two divisions; crossing over and independent segregation create genetic variation']),
  T('crossing over', ['is when homologous chromosomes pair up and swap sections of their chromatids, creating new combinations of alleles']),
  T('photosynthesis', ['6CO₂ + 6H₂O → C₆H₁₂O₆ + 6O₂, using light energy absorbed by chlorophyll', 'has two stages: the light-dependent reaction in the thylakoids and the light-independent reaction (Calvin cycle) in the stroma']),
  T('light-dependent reaction|light dependent reaction', ['happens on the thylakoid membranes: light energy is used to make ATP and reduced NADP', 'photolysis splits water into H⁺ ions, electrons and oxygen']),
  T('calvin cycle|light-independent reaction|light independent reaction', ['happens in the stroma: CO₂ combines with RuBP, catalysed by rubisco, forming two molecules of GP', 'ATP and reduced NADP reduce GP to triose phosphate; some is used to regenerate RuBP']),
  T('respiration|aerobic respiration', ['C₆H₁₂O₆ + 6O₂ → 6CO₂ + 6H₂O, releasing energy that is used to make ATP', 'has four stages: glycolysis, the link reaction, the Krebs cycle and oxidative phosphorylation']),
  T('anaerobic respiration', ['in animals, glucose is converted to lactate; in plants and yeast, to ethanol and carbon dioxide', 'makes only 2 ATP per glucose, from glycolysis']),
  T('glycolysis', ['happens in the cytoplasm: glucose is split into two pyruvate, with a net gain of 2 ATP and 2 reduced NAD']),
  T('link reaction', ['happens in the mitochondrial matrix: pyruvate is decarboxylated and oxidised to acetate, which joins coenzyme A to form acetyl coenzyme A']),
  T('krebs cycle', ['happens in the mitochondrial matrix: it makes reduced NAD, reduced FAD, ATP and CO₂']),
  T('oxidative phosphorylation', ['happens on the inner mitochondrial membrane: electrons pass along the electron transfer chain, protons are pumped into the intermembrane space and flow back through ATP synthase, making ATP', 'oxygen is the final electron acceptor, forming water']),
  T('atp', ['is adenosine triphosphate: adenine, ribose and three phosphate groups', 'is hydrolysed to ADP + Pi by ATP hydrolase, releasing a small amount of energy for the cell']),
  T('dna replication', ['is semi-conservative: each new molecule has one original strand and one new strand', 'DNA helicase unwinds the strands; DNA polymerase joins nucleotides in the 5′ to 3′ direction']),
  T('transcription', ['makes mRNA from a DNA template in the nucleus, catalysed by RNA polymerase']),
  T('translation', ['happens at ribosomes: tRNA anticodons pair with mRNA codons, and the amino acids are joined by peptide bonds']),
  T('mutation|mutations', ['is a change in the base sequence of DNA, such as a substitution, deletion or insertion', 'can change the amino acid sequence and so the tertiary structure of the protein']),
  T('natural selection', ['individuals with an advantageous allele are more likely to survive and reproduce, passing the allele on', 'over many generations the frequency of the advantageous allele increases in the population']),
  T('homeostasis', ['is keeping the internal environment stable, within set limits', 'uses negative feedback to return conditions to the normal level']),
  T('negative feedback', ['a change from the normal level triggers a response that reverses the change, returning it to normal']),
  T('positive feedback', ['a change triggers a response that increases the change further, e.g. oxytocin during childbirth']),
  T('insulin', ['is released by β cells in the islets of Langerhans when blood glucose is too high', 'binds to receptors on liver and muscle cells, increasing glucose uptake and glycogenesis']),
  T('glucagon', ['is released by α cells in the islets of Langerhans when blood glucose is too low', 'activates glycogenolysis and gluconeogenesis in the liver']),
  T('adh', ['is released by the posterior pituitary when the water potential of the blood is too low', 'makes the collecting ducts more permeable to water (more aquaporins), so more water is reabsorbed']),
  T('action potential|action potentials', ['depolarisation: voltage-gated Na⁺ channels open and Na⁺ ions diffuse into the axon', 'repolarisation: Na⁺ channels close and K⁺ channels open, so K⁺ ions diffuse out', 'is all-or-nothing: it only happens if the threshold is reached']),
  T('resting potential', ['is about −70 mV, kept by the sodium-potassium pump (3 Na⁺ out for every 2 K⁺ in) and K⁺ leaking out']),
  T('synapse|synapses', ['an action potential arrives, Ca²⁺ ions diffuse into the presynaptic knob and vesicles release neurotransmitter by exocytosis', 'the neurotransmitter diffuses across the cleft and binds to receptors on the postsynaptic membrane']),
  T('antibody|antibodies', ['are proteins made by plasma cells that bind to one specific antigen', 'have variable regions with a shape complementary to the antigen, forming antigen-antibody complexes']),
  T('vaccination|vaccine|vaccines', ['contains antigens that cause a primary immune response, producing memory cells', 'on a later infection, memory cells give a faster and stronger secondary response']),
  T('phagocytosis', ['a phagocyte engulfs a pathogen into a phagosome; lysosomes fuse with it and lysozymes digest the pathogen']),
  T('haemoglobin|hemoglobin', ['has four polypeptide chains, each with a haem group containing Fe²⁺ that binds oxygen', 'has a high affinity for oxygen at high partial pressures; the Bohr effect lowers its affinity where CO₂ is high']),
  T('transpiration', ['is the evaporation of water from the leaves, mainly through the stomata', 'pulls water up the xylem by cohesion-tension']),
  T('translocation', ['is the movement of sucrose and other organic substances in the phloem from sources to sinks, by mass flow']),
  T('xylem', ['carries water and mineral ions up from the roots; it is made of dead cells strengthened with lignin']),
  T('phloem', ['carries sucrose and amino acids in sieve tube elements, supported by companion cells']),
  T('fluid mosaic model|cell membrane|cell membranes', ['a phospholipid bilayer with proteins scattered through it, which can move', 'cholesterol, glycoproteins and glycolipids are also present']),
  T('succession', ['is the change in a community over time, from pioneer species to a climax community']),
  T('ultrafiltration', ['high blood pressure in the glomerulus forces small molecules (water, glucose, urea, ions) into the Bowman\'s capsule']),
  T('selective reabsorption', ['useful substances such as glucose are reabsorbed in the proximal convoluted tubule by co-transport']),
  // ---------------------------------------------------------------- chemistry
  T('electronegativity', ['is the ability of an atom to attract the bonding pair of electrons in a covalent bond', 'increases across a period and decreases down a group']),
  T('first ionisation energy|first ionization energy|ionisation energy|ionization energy', ['is the energy needed to remove one electron from each atom in one mole of gaseous atoms, forming one mole of gaseous 1+ ions']),
  T('covalent bond|covalent bonds|covalent bonding', ['is a shared pair of electrons between two atoms']),
  T('ionic bond|ionic bonds|ionic bonding', ['is the electrostatic attraction between oppositely charged ions']),
  T('metallic bonding|metallic bond', ['is the electrostatic attraction between positive metal ions and a sea of delocalised electrons']),
  T('hydrogen bond|hydrogen bonds|hydrogen bonding', ['forms between a δ+ hydrogen bonded to N, O or F and a lone pair on an N, O or F atom of another molecule']),
  T('enthalpy change', ['is the heat energy change at constant pressure', 'is negative for exothermic reactions and positive for endothermic ones']),
  T('activation energy', ['is the minimum energy particles need to collide and react']),
  T('catalyst|catalysts', ['speed up a reaction by providing an alternative route with a lower activation energy, without being used up']),
  T("le chatelier's principle|le chatelier", ['if a system at equilibrium is disturbed, the position of equilibrium moves to oppose the change']),
  T('oxidation', ['is the loss of electrons, or an increase in oxidation state']),
  T('reduction', ['is the gain of electrons, or a decrease in oxidation state']),
  T('oxidising agent|oxidizing agent', ['accepts electrons and is itself reduced']),
  T('reducing agent', ['donates electrons and is itself oxidised']),
  T('isotope|isotopes', ['are atoms of the same element with the same number of protons but different numbers of neutrons']),
  T('relative atomic mass', ['is the weighted mean mass of an atom of an element compared with 1/12 of the mass of an atom of carbon-12']),
  T('nucleophile|nucleophiles', ['is an electron-pair donor']),
  T('electrophile|electrophiles', ['is an electron-pair acceptor']),
  T('free radical|free radicals|radical', ['is a species with an unpaired electron', 'forms by homolytic fission, e.g. in UV light']),
  T('homolytic fission', ['a covalent bond breaks and each atom takes one electron, forming two free radicals']),
  T('heterolytic fission', ['a covalent bond breaks and one atom takes both electrons, forming a cation and an anion']),
  T('brønsted-lowry acid|bronsted-lowry acid|bronsted lowry acid', ['is a proton (H⁺) donor']),
  T('brønsted-lowry base|bronsted-lowry base|bronsted lowry base', ['is a proton (H⁺) acceptor']),
  T('buffer|buffers', ['is a solution that resists changes in pH when small amounts of acid or base are added']),
  T('mole|moles', ['is the amount of substance containing 6.022 × 10²³ particles (the Avogadro constant)']),
  T('structural isomers|structural isomer', ['have the same molecular formula but a different structural formula']),
  T('stereoisomers|stereoisomer', ['have the same structural formula but a different arrangement of atoms in space']),
  T('e/z isomerism|e-z isomerism|e/z isomers', ['occurs because there is restricted rotation about the C=C bond, with two different groups on each carbon']),
  T('chiral|optical isomers|enantiomers', ['a chiral carbon has four different groups attached, giving two non-superimposable mirror images']),
  T('electrophilic addition', ['the electrons in the C=C π bond attack the electrophile, forming a carbocation, which a negative ion then attacks']),
  T('nucleophilic substitution', ['a nucleophile attacks the δ+ carbon of a haloalkane and the halide ion leaves']),
  // ---------------------------------------------------------------- maths
  T('differentiation|derivative|differentiate', ['gives the gradient of the curve: d/dx(xⁿ) = nxⁿ⁻¹']),
  T('stationary point|stationary points|turning point|turning points', ['occur where dy/dx = 0', 'use d²y/dx²: negative means a maximum, positive means a minimum']),
  T('integration|integrate', ['∫xⁿ dx = xⁿ⁺¹/(n + 1) + c, for n ≠ −1', 'a definite integral gives the area between the curve and the x-axis']),
  T('quadratic formula', ['x = (−b ± √(b² − 4ac)) / 2a']),
  T('discriminant', ['b² − 4ac: > 0 two real roots, = 0 one repeated root, < 0 no real roots']),
  T('chain rule', ['dy/dx = dy/du × du/dx']),
  T('product rule', ['d/dx(uv) = u dv/dx + v du/dx']),
  T('quotient rule', ['d/dx(u/v) = (v du/dx − u dv/dx) / v²']),
  T('binomial expansion', ['(a + b)ⁿ = Σ ⁿCᵣ aⁿ⁻ʳ bʳ, for r = 0 to n']),
  T('laws of logarithms|log laws', ['log a + log b = log ab', 'log a − log b = log (a/b)', 'n log a = log aⁿ']),
  T('arithmetic sequence|arithmetic series|arithmetic progression', ['uₙ = a + (n − 1)d', 'Sₙ = n/2 (2a + (n − 1)d)']),
  T('geometric sequence|geometric series|geometric progression', ['uₙ = arⁿ⁻¹', 'Sₙ = a(1 − rⁿ)/(1 − r)', 'S∞ = a/(1 − r) when |r| < 1']),
  T('radians|radian', ['π radians = 180°', 'arc length s = rθ, sector area = ½r²θ']),
  T("newton's second law", ['resultant force = mass × acceleration (F = ma)']),
  T('suvat|suvat equations', ['v = u + at', 's = ut + ½at²', 'v² = u² + 2as', 's = ½(u + v)t']),
  T('trigonometric identities|trig identities', ['sin²x + cos²x = 1', 'tan x = sin x / cos x']),
  T('normal distribution', ['is symmetrical about the mean μ; about 68% of values lie within one standard deviation of the mean']),
  T('independent events', ['P(A and B) = P(A) × P(B)']),
];

const norm = (s) => s.toLowerCase().replace(/[‐‑‒–—−]/g, '-').replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
const KEYS = [];
for (const t of TERMS) for (const k of t.k) KEYS.push({ k: norm(k), t });
KEYS.sort((a, b) => b.k.length - a.k.length); // longest first: "facilitated diffusion" before "diffusion"
const TAIL = /^(?:s|es)?\s*(?::|-|=|is|are|means|does|do|uses?|use of|role|function)?\s*$/;

// The suggestions for the end of this line of text, or null.
export function suggestFor(line) {
  const t = norm(line).replace(/\s+$/, (m) => (m ? ' ' : ''));
  if (t.length < 3) return null;
  for (const { k, t: entry } of KEYS) {
    const i = t.lastIndexOf(k);
    if (i < 0 || (i > 0 && /[a-z0-9]/.test(t[i - 1]))) continue;
    if (!TAIL.test(t.slice(i + k.length))) continue;
    return { term: entry.k[0], items: entry.c };
  }
  return null;
}
