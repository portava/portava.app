'use strict';
/** Babel plugin: gives TripDetailScreen the directive that makes React Compiler leave it alone. */
module.exports = ({ types: t }) => ({
  visitor: {
    Program(program) {
      for (const statement of program.node.body) {
        if (statement.type === 'FunctionDeclaration' && statement.id?.name === 'TripDetailScreen') {
          statement.body.directives.push(t.directive(t.directiveLiteral('use no memo')));
        }
      }
    },
  },
});
