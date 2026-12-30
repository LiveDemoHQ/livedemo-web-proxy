function replaceLinkVarsInText(text, link) {
  if (typeof text !== 'string') return text
  let result = text;

  link.variables.forEach(variable => {
    const pattern = new RegExp(`\\{\\{\\s*${variable.name}\\s*\\}\\}`, 'g');
    result = result.replace(pattern, variable.value);
  });

  return result;
}

function processLiveDemoLinkUpdates(liveDemo, link) {


  liveDemo.screens = liveDemo.screens.map(screen => {
    screen.steps = (screen.steps || []).map(step => {
      if (step && step.view) {
        step.view.content = replaceLinkVarsInText(step.view.content, link)
        if (step.view.popup) {
          step.view.popup.title = replaceLinkVarsInText(step.view.popup.title, link)
          step.view.popup.description = replaceLinkVarsInText(step.view.popup.description, link)
        }

      }

      return step
    })

    return screen
  })

  return liveDemo
}


// Takes JSON text (already JSON.stringify'd) for a <script type="application/ld+json"> block.
// JSON.stringify keeps "</script>" as is, which would close the block early. < is the same
// character inside a JSON string, so the text still parses to the same value.
const jsonForScript = function (jsonText) {
  return String(jsonText).replace(/</g, '\\u003c')
}

module.exports = {
  processLiveDemoLinkUpdates,
  replaceLinkVarsInText,
  jsonForScript
}
