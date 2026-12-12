# Errores frecuentes objetivo 4

> Consulta [los del año pasado](objetivo-4-25-26.md)

Tened en cuenta que este objetivo, como el resto, tiene que revisarlo el
profesor personalmente para poder ayudar al estudiante. Si usáis AI generativa
para generar 30 ficheros y más de mil líneas de código, se hace imposible
revisarlo. Tratad de reducir el problema a una dimensión que sea manejable por
los dos.

En todo caso, usar IA indiscriminadamente no es nunca una buena idea y acaba
siendo más problema que solución, porque rara vez el código generado sigue las
buenas prácticas y aunque las siga, no se habrá aprendido nada si se ha hecho
integralmente con IA.

## Sobre las bibliotecas de test

- Igual que en el [objetivo 3](objetivo-3.md), no uséis criterios arbitrarios,
  que todos cumplan o irrelevantes. Por ejemplo, ¿número de dependencias os
  parece que es objetivo (e inmutable independientemente de la versión? Son el
  tipo de criterios que añade la IA, por lo que es conveniente que no se use la
  IA para nada en este apartado.
- El coste de instalación es indistinguible dentro de todo lo que se va a
  instalar más adelante.
- No mirar las herramientas para ver si efectivamente hacen lo que deben
  hacer. Muchas de ellas, especialmente las sigeridas por la IA, no lo son.

## Errores en el código

El problema principal en este apartado es que me encuentro repetidamente
explicando al estudiante lo que hace su código, cuando no hace lo que debe,
sigue malas prácticas o simplemente no resuelve el problema. Lo mejor es usar IA
solo para aspectos puramente sintácticos y con ideas muy claras de lo que debe
hacer al nivel de función. Un nivel superior puede poner en peligro la
superación del objetivo, sobre todo si después de tres entregas se comprueba que
el estudiante no entiende lo que hace el código.
- Un fichero de 400 líneas no puede considerarse mínimo. Enviar todo lo que os
  genera la IA sin decidir qué es lo importante no os hace mejores programadores
  ni crea mejor código, simplemente se está creando *slop* que es imposible de
  revisar por un ser humano. Si no tienes claro qué es lo que tienes que
  testear, que es la lógica de negocio, trata de entender primero eso y luego
  generar tests para eso.
- En muchos casos, o bien porque os lo he dicho yo, o porque se ha aprobado por
  el trabajo realizado por la otra persona, o porque simplemente no se han
  tenido en cuenta los problemas a la hora de crear el modelo, tendrás que
  trabajar sobre el modelo, cambiándolo. Tendrás que tener en cuenta todo lo que
  se dijo en el objetivo 2 sobre las entidades y las fuentes de verdad: si no
  hay una única fuente de verdad que tendrá que estar gestionada por una
  entidad, no puedes de ninguna manera aplicarle la lógica de negocio.
- **No se puede usar ninguna biblioteca externa**. Esto tendría que haber
  quedado claro desde el objetivo 0.
- Parece bastante obvio, pero hay que programar la lógica de negocio.
- En muchos casos o en la mayoría, la IA mete toda la lógica de negocio en los
  tests. Conviene revisar muy bien esto y modularizar correctamente, entendiendo
  siempre lo que se está entregando.
- Igual que no se puede trabajar sin entidad, no se puede trabajar sin objetos
  valor. Una cosa es que los objetos valor no se sepan construir ni validar a si
  mismos, otra cosa es que sean simples peleles dentro de una entidad que
  contenga toda su lógica de negocio. Los objetos valor pueden tener lógica de
  negocio y pueden testearse; únicamente habrá que construirlos a través de la
  entidad y extraerlos de la misma para poder trabajar con ellos.
